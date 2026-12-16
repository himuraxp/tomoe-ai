#!/usr/bin/env node

import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const NODE_MIN_MAJOR = 20;
const MANAGED = [
  "VERSION",
  "bin/tomoe",
  "scripts/admission.mjs",
  "scripts/generate-config.mjs",
  "scripts/prepare-workspace.mjs",
  "scripts/session.mjs",
  "scripts/test-validate-profile.mjs",
  "scripts/validate-profile.mjs",
  "scripts/verify-isolation.sh",
  "schemas/profile.schema.json",
  "adapters/README.md",
  "adapters/fictive/index.mjs",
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
const home = arg("--home") ? resolve(arg("--home")) : resolve(join(homedir(), ".tomoe"));
const profileArg = arg("--profile") ? resolve(arg("--profile")) : null;

if (!source) {
  console.error("usage: install.mjs --source <distribution clone> [--home <dir>] [--profile <profile.json>] [--update]");
  process.exit(2);
}
if (!existsSync(source)) {
  console.error(`install: source not found: ${source}`);
  process.exit(2);
}
if (home === resolve("/") || (home === source || home.startsWith(source + "/"))) {
  console.error("install: the home directory must live outside the distribution source");
  process.exit(2);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function runGit(cwd, ...gitArgs) {
  const result = spawnSync("git", gitArgs, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    console.error(`install: git ${gitArgs.join(" ")} failed in ${cwd}: ${(result.stderr ?? "").trim()}`);
    process.exit(2);
  }
  return result.stdout;
}

function refuse(message) {
  console.error(`install: ${message}`);
  process.exit(2);
}

function refuseBeforeMutation(message) {
  console.error(`install: refusing before any change — ${message}`);
  process.exit(2);
}

const manifestPath = join(home, "manifest.json");
const existingManifest = (() => {
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    refuseBeforeMutation(`${manifestPath} is not readable JSON — run the installer without --update to rebuild, or fix/remove the manifest`);
  }
})();

if (isUpdate && !existingManifest) {
  refuseBeforeMutation(`--update requires an existing installation (no manifest at ${manifestPath})`);
}

if (!isUpdate && existingManifest) {
  console.error(`install: an installation already exists at ${home} (release ${existingManifest.active_release}) — use --update`);
  process.exit(2);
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

let engineVersion = null;
let engineSha256 = null;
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
engineVersion = versionResult.stdout.trim().split("\n")[0];
engineSha256 = sha256File(engine);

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
rmSync(releaseDir, { recursive: true, force: true });
renameSync(staging, releaseDir);

const managedFiles = MANAGED.map((path) => ({ path, sha256: sha256File(join(releaseDir, path)) }));

const previousRelease = existingManifest?.active_release ?? null;
for (const entry of readdirSync(releasesDir)) {
  if (entry === releaseId || entry === previousRelease) continue;
  rmSync(join(releasesDir, entry), { recursive: true, force: true });
}

mkdirSync(join(home, "bin"), { recursive: true });
copyFileSync(join(releaseDir, "bin/tomoe"), join(home, "bin/tomoe"));
chmodSync(join(home, "bin/tomoe"), 0o755);
if (profileArg) {
  mkdirSync(profilesDir, { recursive: true });
  copyFileSync(profileArg, join(profilesDir, basename(profileArg)));
}

const manifest = {
  manifest_version: MANIFEST_VERSION,
  distribution_version: distributionVersion,
  source_commit: sourceCommit,
  active_release: releaseId,
  previous_release: previousRelease,
  profile_schema_version: SCHEMA_VERSION,
  installed_at: new Date().toISOString(),
  opencode: { version: engineVersion, sha256: engineSha256 },
  managed_files: managedFiles,
};

const manifestTmp = `${manifestPath}.tmp`;
writeFileSync(manifestTmp, `${JSON.stringify(manifest, null, 2)}\n`);
renameSync(manifestTmp, manifestPath);

const action = isUpdate ? "updated" : "installed";
console.log(`tomoe ${action}: ${releaseId} (previous: ${previousRelease ?? "none"})`);
console.log(`  home: ${home}`);
console.log(`  launcher: ${join(home, "bin/tomoe")}`);
console.log(`  managed files: ${managedFiles.length} (sha256 recorded)`);
console.log(`  opencode: ${engineVersion} (sha256 ${engineSha256.slice(0, 12)}…)`);
console.log(`  profiles preserved: ${existsSync(profilesDir) ? readdirSync(profilesDir).filter((f) => f.endsWith(".json")).join(", ") || "none" : "none"}`);
