#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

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
const homeArg = arg("--home") ? resolve(arg("--home")) : resolve(join(homedir(), ".tomoe"));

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

function rmEmptyTree(dir, floor) {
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

function readInventory(releaseDir) {
  const inventoryPath = join(releaseDir, "inventory.json");
  if (!existsSync(inventoryPath)) return null;
  try {
    return JSON.parse(readFileSync(inventoryPath, "utf8"));
  } catch {
    return null;
  }
}

if (!existsSync(homeArg)) {
  console.log(`tomoe: nothing to uninstall (no installation at ${homeArg})`);
  process.exit(0);
}

const home = realpathSync(homeArg);
if (home === "/" || home === realpathSync(homedir())) {
  console.error(`uninstall: refusing to remove ${home} — the home directory must not be the filesystem root or your user home`);
  process.exit(2);
}

if (purge && !confirmed) {
  console.error(`uninstall: --purge removes Tomoe's own data (profiles, state) in addition to the distribution at ${home} — rerun with --yes to confirm`);
  process.exit(2);
}

const releasesRoot = join(home, "releases");
const manifestPath = join(home, "manifest.json");
const manifest = (() => {
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return undefined;
  }
})();

function refuseUnreadableManifest() {
  console.error(`uninstall: ${manifest === undefined ? "unreadable manifest" : "no manifest"} at ${manifestPath} — the ownership of the files cannot be established, so nothing is removed (repair the installation first or remove it manually)`);
  process.exit(2);
}

if (!manifest) {
  if (readdirSync(home).length === 0) {
    rmdirSync(home);
    console.log(`tomoe: empty installation directory removed (${home})`);
    process.exit(0);
  }
  refuseUnreadableManifest();
}

const activeRelease = String(manifest.active_release ?? "");
const activeDir = join(releasesRoot, activeRelease);
const divergent = new Set();

for (const managed of manifest.managed_files ?? []) {
  const path = String(managed.path ?? "");
  const file = join(activeDir, path);
  if (!existsSync(file)) continue;
  const realFile = realpathSync(file);
  const realRelease = realpathSync(activeDir);
  if (realFile !== realRelease && !realFile.startsWith(realRelease + "/")) {
    console.error(`uninstall: refusing unsafe managed path resolving physically outside the release: ${path} -> ${realFile}`);
    process.exit(2);
  }
  if (typeof managed.sha256 === "string" && sha256File(file) !== managed.sha256) {
    divergent.add(path);
  }
}

const launcher = join(home, "bin/tomoe");
const expectedLauncher = join(activeDir, "bin/tomoe");
if (existsSync(launcher) && existsSync(expectedLauncher) && sha256File(launcher) !== sha256File(expectedLauncher)) {
  divergent.add("bin/tomoe");
}
for (const path of divergent) {
  console.warn(`uninstall: managed file modified locally, preserved: ${path}`);
}

function removeRelease(releaseDir, inventory, divergentPaths) {
  const realRelease = realpathSync(releaseDir);
  for (const managed of inventory?.managed_files ?? []) {
    const path = String(managed.path ?? "");
    const file = join(releaseDir, path);
    if (!existsSync(file)) continue;
    const realFile = realpathSync(file);
    if (realFile !== realRelease && !realFile.startsWith(realRelease + "/")) {
      console.error(`uninstall: refusing unsafe managed path resolving physically outside the release: ${path} -> ${realFile}`);
      process.exit(2);
    }
    if (divergentPaths.has(path)) continue;
    rmSync(file, { force: true });
  }
  rmSync(join(releaseDir, "inventory.json"), { force: true });
  rmEmptyTree(releaseDir, releasesRoot);
}

if (existsSync(releasesRoot)) {
  for (const release of readdirSync(releasesRoot)) {
    const dir = join(releasesRoot, release);
    const inventory = readInventory(dir);
    if (!inventory) {
      console.warn(`uninstall: release ${release} has no readable inventory — it is preserved (ownership cannot be established)`);
      continue;
    }
    const divergentPaths = new Set();
    for (const managed of inventory.managed_files ?? []) {
      const file = join(dir, String(managed.path ?? ""));
      if (existsSync(file) && typeof managed.sha256 === "string" && sha256File(file) !== managed.sha256) {
        divergentPaths.add(String(managed.path));
      }
    }
    for (const path of divergentPaths) {
      console.warn(`uninstall: managed file modified locally, preserved (${release}): ${path}`);
    }
    removeRelease(dir, inventory, divergentPaths);
  }
  rmDirIfEmpty(releasesRoot);
}

rmSync(join(home, "staging"), { recursive: true, force: true });
if (!divergent.has("bin/tomoe")) {
  rmSync(launcher, { force: true });
  rmDirIfEmpty(join(home, "bin"));
}

const removedTomoeData = [];
for (const owned of ["profiles", "state"]) {
  if (!purge) continue;
  const ownedDir = join(home, owned);
  if (existsSync(ownedDir)) {
    rmSync(ownedDir, { recursive: true, force: true });
    removedTomoeData.push(`${owned}/`);
  }
}
rmSync(manifestPath, { force: true });

const unknownRootEntries = readdirSync(home);
if (unknownRootEntries.length > 0) {
  console.log(`  preserved (unrecognized, ownership not established): ${unknownRootEntries.join(", ")}`);
  console.log(`  home kept: ${home}`);
} else {
  rmSync(home, { recursive: true, force: true });
  console.log(`  home removed (no unrecognized files left): ${home}`);
}
console.log(`tomoe uninstalled: distribution removed (release ${activeRelease}, previous: ${manifest.previous_release ?? "none"})${purge ? ` + Tomoe data removed: ${removedTomoeData.join(", ")}` : " (profiles, state and user files preserved)"}`);
