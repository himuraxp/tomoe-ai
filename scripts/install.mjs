#!/usr/bin/env node

import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { removeReleaseByInventory } from "./release-inventory.mjs";

const NODE_MIN_MAJOR = 20;
const MANAGED = [
  "VERSION",
  "bin/tomoe",
  "scripts/admission.mjs",
  "scripts/generate-config.mjs",
  "scripts/prepare-workspace.mjs",
  "scripts/review.mjs",
  "scripts/review-instruction.md",
  "scripts/session.mjs",
  "scripts/test-validate-profile.mjs",
  "scripts/validate-profile.mjs",
  "scripts/release-inventory.mjs",
  "scripts/verify-isolation.sh",
  "schemas/profile.schema.json",
  "adapters/README.md",
  "adapters/fictive/index.mjs",
  "adapters/fictive/engine.mjs",
];
const EXECUTABLES = new Set(["bin/tomoe", "scripts/verify-isolation.sh"]);
const MANIFEST_VERSION = 1;

const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor < NODE_MIN_MAJOR) {
  console.error(`install: Node.js >= ${NODE_MIN_MAJOR} required (found ${process.versions.node})`);
  process.exit(2);
}

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i > -1 ? args[i + 1] : null;
};
const hasFlag = (name) => args.includes(name);
const isUpdate = hasFlag("--update");
const source = arg("--source") ? resolve(arg("--source")) : null;
const homeArg = arg("--home") ? resolve(arg("--home")) : resolve(join(homedir(), ".tomoe"));
const profileArg = arg("--profile") ? resolve(arg("--profile")) : null;

function refuse(message) {
  console.error(`install: ${message}`);
  process.exit(2);
}

function refuseBeforeMutation(message) {
  console.error(`install: refusing before any change — ${message}`);
  process.exit(2);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function runGit(cwd, ...gitArgs) {
  const result = spawnSync("git", gitArgs, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    refuse(`git ${gitArgs.join(" ")} failed in ${cwd}: ${(result.stderr ?? "").trim()}`);
  }
  return result.stdout;
}

if (!source) {
  console.error("usage: install.mjs --source <distribution clone> [--home <dir>] [--profile <profile.json>] [--update]");
  process.exit(2);
}
if (!existsSync(source)) {
  refuse(`source not found: ${source}`);
}

const sourceCommit = runGit(source, "rev-parse", "HEAD").trim();
const dirty = runGit(source, "diff-index", "HEAD", "--name-only").trim();
if (dirty.length > 0) {
  refuseBeforeMutation(`the source has modified tracked files (git diff-index HEAD): ${dirty.split("\n").slice(0, 5).join(", ")} — install from a clean checkout`);
}

const tracked = new Set(runGit(source, "ls-files").split("\n").filter(Boolean));
const missingFromSource = MANAGED.filter((path) => !tracked.has(path));
if (missingFromSource.length > 0) {
  refuseBeforeMutation(`canonical distribution files are not tracked in the source: ${missingFromSource.join(", ")}`);
}
for (const path of MANAGED) {
  if (statSync(join(source, path)).isSymbolicLink()) {
    refuseBeforeMutation(`canonical distribution file is a symlink: ${path}`);
  }
}

const distributionVersion = readFileSync(join(source, "VERSION"), "utf8").trim();
const releaseId = `v${distributionVersion}-${sourceCommit.slice(0, 7)}`;

const engine = process.env.TOMOE_OPENCODE ? resolve(process.env.TOMOE_OPENCODE) : (() => {
  const which = spawnSync("which", ["opencode"], { encoding: "utf8" });
  return which.status === 0 && which.stdout.trim() ? which.stdout.trim() : null;
})();
if (!engine || !existsSync(engine)) {
  refuseBeforeMutation("the opencode binary cannot be found on PATH (or $TOMOE_OPENCODE) — install opencode first");
}
const versionResult = spawnSync(engine, ["--version"], { encoding: "utf8" });
if (versionResult.status !== 0) {
  refuseBeforeMutation(`opencode --version failed: ${(versionResult.stderr ?? "").trim()}`);
}
const engineVersion = versionResult.stdout.trim().split("\n")[0];
const engineSha256 = sha256File(engine);

mkdirSync(homeArg, { recursive: true });
const home = realpathSync(homeArg);
if (home === "/" || home === realpathSync(homedir()) || home === realpathSync(source) || home.startsWith(realpathSync(source) + "/")) {
  refuse("the home directory must live outside the distribution source");
}

const manifestPath = join(home, "manifest.json");
const existingManifest = (() => {
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    refuseBeforeMutation(`${manifestPath} is not readable JSON — run uninstall with --purge --yes after repairing, or fix/remove the manifest`);
  }
})();

if (isUpdate && !existingManifest) {
  refuseBeforeMutation(`--update requires an existing installation (no manifest at ${manifestPath})`);
}

if (existingManifest && !isUpdate) {
  if (existingManifest.active_release === releaseId) {
    const divergent = (existingManifest.managed_files ?? []).filter((managed) => {
      const file = join(home, "releases", existingManifest.active_release, managed.path);
      return !existsSync(file) || sha256File(file) !== managed.sha256;
    });
    if (divergent.length > 0 || existingManifest.opencode?.sha256 !== engineSha256) {
      refuseBeforeMutation(`installation diverges from release ${releaseId} (${divergent.length > 0 ? `modified managed files: ${divergent.join(", ")}` : "the engine fingerprint changed"}) — diagnose and repair before reinstalling`);
    }
    const activeDir = join(home, "releases", releaseId);
    const launcher = join(home, "bin/tomoe");
    const launcherIntact = existsSync(launcher) && existsSync(join(activeDir, "bin/tomoe")) && sha256File(launcher) === sha256File(join(activeDir, "bin/tomoe"));
    if (!launcherIntact) {
      mkdirSync(join(home, "bin"), { recursive: true });
      const launcherTmp = `${launcher}.tmp`;
      copyFileSync(join(activeDir, "bin/tomoe"), launcherTmp);
      chmodSync(launcherTmp, 0o755);
      renameSync(launcherTmp, launcher);
      console.log(`tomoe: release ${releaseId} is intact — the installed launcher was missing or divergent and has been restored`);
      process.exit(0);
    }
    console.log(`tomoe: release ${releaseId} is already installed and intact — success without mutation (profiles are not touched on a no-mutation reinstall)`);
    process.exit(0);
  }
  refuseBeforeMutation(`a different version is installed (${existingManifest.active_release} -> ${releaseId}) — use --update to upgrade`);
}

const staging = join(home, "staging");
rmSync(staging, { recursive: true, force: true });
mkdirSync(join(staging, "bin"), { recursive: true });
for (const path of MANAGED) {
  const target = join(staging, path);
  mkdirSync(join(target, ".."), { recursive: true });
  copyFileSync(join(source, path), target);
  if (EXECUTABLES.has(path)) chmodSync(target, 0o755);
}
for (const path of MANAGED) {
  const staged = join(staging, path);
  if (!existsSync(staged) || sha256File(staged) !== sha256File(join(source, path))) {
    refuse(`staged copy diverges from the source for ${path} — installation aborted`);
  }
}

const validateModule = await import(pathToFileURL(join(staging, "scripts", "validate-profile.mjs")).href);
const { SCHEMA_VERSION, validateProfileDocument } = validateModule;

const profilesDir = join(home, "profiles");
if (profileArg) {
  let profile;
  try {
    profile = JSON.parse(readFileSync(profileArg, "utf8"));
  } catch {
    refuseBeforeMutation(`${profileArg} is not readable JSON`);
  }
  const result = validateProfileDocument(profile);
  if (!result.valid) {
    refuseBeforeMutation(`profile ${profileArg} is invalid and the installation stopped: ${result.errors.join("; ")}`);
  }
  const targetProfile = join(profilesDir, basename(profileArg));
  if (existsSync(targetProfile)) {
    if (readFileSync(targetProfile).equals(readFileSync(profileArg))) {
      console.log(`tomoe: profile ${basename(profileArg)} is already installed unchanged — no overwrite`);
    } else {
      refuseBeforeMutation(`profile ${basename(profileArg)} already exists with different content — automatic overwrite is forbidden in V0 (remove it explicitly or choose another name)`);
    }
  }
}

if (existingManifest && existingManifest.profile_schema_version !== SCHEMA_VERSION) {
  refuseBeforeMutation(`profile schema changed (${existingManifest.profile_schema_version} -> ${SCHEMA_VERSION}) — a demonstrated migration is required, refusing the update (V0 rule)`);
}

if (existingManifest && existsSync(profilesDir)) {
  for (const entry of readdirSync(profilesDir)) {
    if (!entry.endsWith(".json")) continue;
    const profilePath = join(profilesDir, entry);
    let profile;
    try {
      profile = JSON.parse(readFileSync(profilePath, "utf8"));
    } catch {
      refuseBeforeMutation(`existing profile ${profilePath} is not readable JSON — fix or remove it before the update`);
    }
    const result = validateProfileDocument(profile);
    if (!result.valid) {
      refuseBeforeMutation(`existing profile ${profilePath} is not valid for distribution ${releaseId}: ${result.errors.join("; ")}`);
    }
  }
}

const releasesDir = join(home, "releases");
mkdirSync(releasesDir, { recursive: true });
const releaseDir = join(releasesDir, releaseId);

if (existsSync(releaseDir)) {
  const stagedShas = MANAGED.map((path) => sha256File(join(staging, path)));
  const intact = MANAGED.every((path, i) => {
    const file = join(releaseDir, path);
    return existsSync(file) && sha256File(file) === stagedShas[i];
  });
  if (!intact) {
    refuseBeforeMutation(`release ${releaseId} already exists and diverges from the verified source — releases are immutable in V0: repair the existing release explicitly (uninstall + reinstall)`);
  }
  console.log(`tomoe: release ${releaseId} already prepared and intact — reusing it without mutation`);
  rmSync(staging, { recursive: true, force: true });
} else {
  renameSync(staging, releaseDir);
}

const inventoryPath = join(releaseDir, "inventory.json");
if (!existsSync(inventoryPath)) {
  const inventory = {
    release: releaseId,
    created_at: new Date().toISOString(),
    managed_files: MANAGED.map((path) => ({ path, sha256: sha256File(join(releaseDir, path)) })),
  };
  writeFileSync(`${inventoryPath}.tmp`, `${JSON.stringify(inventory, null, 2)}\n`);
  renameSync(`${inventoryPath}.tmp`, inventoryPath);
}

const previousRelease = existingManifest?.active_release ?? null;

if (profileArg) {
  mkdirSync(profilesDir, { recursive: true });
  const targetProfile = join(profilesDir, basename(profileArg));
  if (!existsSync(targetProfile)) {
    copyFileSync(profileArg, targetProfile);
  }
}

const manifest = {
  manifest_version: MANIFEST_VERSION,
  distribution_version: distributionVersion,
  source_commit: sourceCommit,
  active_release: releaseId,
  previous_release: previousRelease,
  profile_schema_version: SCHEMA_VERSION,
  installed_at: (existingManifest?.active_release === releaseId ? existingManifest.installed_at : null) ?? new Date().toISOString(),
  opencode: { version: engineVersion, sha256: engineSha256 },
  managed_files: MANAGED.map((path) => ({ path, sha256: sha256File(join(releaseDir, path)) })),
};

const manifestTmp = `${manifestPath}.tmp`;
writeFileSync(manifestTmp, `${JSON.stringify(manifest, null, 2)}\n`);
renameSync(manifestTmp, manifestPath);

const launcher = join(home, "bin/tomoe");
mkdirSync(join(home, "bin"), { recursive: true });
const launcherTmp = `${launcher}.tmp`;
copyFileSync(join(releaseDir, "bin/tomoe"), launcherTmp);
chmodSync(launcherTmp, 0o755);
renameSync(launcherTmp, launcher);

for (const entry of readdirSync(releasesDir)) {
  if (entry === releaseId || entry === previousRelease) continue;
  const result = removeReleaseByInventory(join(releasesDir, entry), releasesDir);
  if (result.status === "preserved-unsafe") {
    console.warn(`tomoe: release ${entry} preserved — managed paths resolve physically outside the release: ${result.unsafe.join(", ")}`);
    continue;
  }
  if (result.status === "preserved-redirected" || result.status === "preserved-no-inventory" || result.status === "preserved-invalid-inventory") {
    console.warn(`tomoe: release ${entry} preserved (${result.status === "preserved-redirected" ? "redirected physical location" : result.status === "preserved-no-inventory" ? "no readable inventory" : "structurally invalid inventory"} — ownership cannot be established)`);
    continue;
  }
  if (result.preserved.length > 0) {
    console.warn(`tomoe: release ${entry} cleaned with locally modified files preserved: ${result.preserved.join(", ")}`);
  }
}

const action = isUpdate ? "updated" : "installed";
console.log(`tomoe ${action}: ${releaseId} (previous: ${previousRelease ?? "none"})`);
console.log(`  home: ${home}`);
console.log(`  launcher: ${launcher}`);
console.log(`  managed files: ${manifest.managed_files.length} (sha256 recorded per release inventory)`);
console.log(`  opencode: ${engineVersion} (sha256 ${engineSha256.slice(0, 12)}…)`);
console.log(`  profiles preserved: ${existsSync(profilesDir) ? readdirSync(profilesDir).filter((f) => f.endsWith(".json")).join(", ") || "none" : "none"}`);
