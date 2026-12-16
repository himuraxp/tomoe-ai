#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";

const NODE_MIN_MAJOR = 20;
const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor < NODE_MIN_MAJOR) {
  console.error(`uninstall: Node.js >= ${NODE_MIN_MAJOR} required (found ${process.versions.node})`);
  process.exit(2);
}

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i > -1 ? args[i + 1] : null;
};
const hasFlag = (name) => args.includes(name);
const purge = hasFlag("--purge");
const confirmed = hasFlag("--yes");
const home = arg("--home") ? resolve(arg("--home")) : resolve(join(homedir(), ".tomoe"));

if (home === resolve("/") || home === resolve(homedir())) {
  console.error(`uninstall: refusing to remove ${home} — the home directory must not be the filesystem root or your user home`);
  process.exit(2);
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function rmDirIfEmpty(dir) {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    return;
  }
}

function rmEmptyTree(dir, stop) {
  const floor = resolve(stop);
  const strip = (d) => {
    let entries = [];
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) strip(join(d, entry.name));
    }
    try {
      if (readdirSync(d).length === 0) rmdirSync(d);
    } catch {
      return;
    }
  };
  strip(resolve(dir));
  let current = resolve(dir);
  while (current !== floor && current.startsWith(floor)) {
    try {
      if (readdirSync(current).length > 0) return;
      rmdirSync(current);
    } catch {
      return;
    }
    current = dirname(current);
  }
}

const manifestPath = join(home, "manifest.json");
const manifest = (() => {
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return undefined;
  }
})();

if (purge) {
  if (!confirmed) {
    console.error(`uninstall: --purge removes ALL of ${home} (profiles, state and distribution) — rerun with --yes to confirm`);
    process.exit(2);
  }
  rmSync(home, { recursive: true, force: true });
  console.log(`tomoe purged: ${home} removed entirely (profiles, state and distribution)`);
  process.exit(0);
}

if (manifest === undefined) {
  console.error(`uninstall: ${manifestPath} is not readable JSON — Tomoe cannot distinguish its files from yours without the manifest; use --purge --yes to remove everything instead`);
  process.exit(2);
}

if (!manifest) {
  if (!existsSync(home)) {
    console.log(`tomoe: nothing to uninstall (no installation at ${home})`);
    process.exit(0);
  }
  console.error(`uninstall: no manifest at ${manifestPath} — Tomoe cannot distinguish its files from yours; use --purge --yes to remove everything instead`);
  process.exit(2);
}

const releaseDir = join(home, "releases", String(manifest.active_release ?? ""));
const divergent = [];
for (const managed of manifest.managed_files ?? []) {
  const path = String(managed.path ?? "");
  const absolute = resolve(join(releaseDir, path));
  if (!absolute.startsWith(resolve(releaseDir) + "/")) {
    console.error(`uninstall: refusing unsafe managed path outside the active release: ${path}`);
    process.exit(2);
  }
  if (existsSync(absolute) && typeof managed.sha256 === "string" && sha256File(absolute) !== managed.sha256) {
    divergent.push(path);
  }
}

const launcher = join(home, "bin/tomoe");
const expectedLauncher = join(releaseDir, "bin/tomoe");
if (existsSync(launcher) && existsSync(expectedLauncher) && sha256File(launcher) !== sha256File(expectedLauncher)) {
  divergent.push("bin/tomoe");
}
for (const path of divergent) {
  console.warn(`uninstall: managed file modified locally, preserved: ${path}`);
}

const releasesRoot = join(home, "releases");
if (existsSync(releasesRoot)) {
  const activeDir = resolve(releaseDir);
  for (const release of readdirSync(releasesRoot)) {
    const dir = join(releasesRoot, release);
    for (const managed of manifest.managed_files ?? []) {
      const path = String(managed.path);
      if (resolve(dir) === activeDir && divergent.includes(path)) continue;
      rmSync(join(dir, path), { force: true });
    }
    rmEmptyTree(dir, releasesRoot);
    if (existsSync(dir)) {
      console.warn(`uninstall: unrecognized files kept in ${dir}`);
    }
  }
  rmDirIfEmpty(releasesRoot);
}
rmSync(join(home, "staging"), { recursive: true, force: true });
if (!divergent.includes("bin/tomoe")) {
  rmSync(launcher, { force: true });
  rmDirIfEmpty(join(home, "bin"));
}
rmSync(manifestPath, { force: true });

console.log(`tomoe uninstalled: distribution removed (release ${manifest.active_release}, previous: ${manifest.previous_release ?? "none"})`);
console.log(`  preserved: profiles/, state/ and any user files${divergent.length > 0 ? ` + locally modified: ${divergent.join(", ")}` : ""}`);
console.log(`  home kept: ${home}`);
