import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const HEX64 = /^[0-9a-f]{64}$/;

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function readInventory(releaseDir) {
  const inventoryPath = join(releaseDir, "inventory.json");
  if (!existsSync(inventoryPath)) return null;
  try {
    return JSON.parse(readFileSync(inventoryPath, "utf8"));
  } catch {
    return null;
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

export function validateInventory(inventory) {
  if (!inventory || typeof inventory !== "object" || Array.isArray(inventory)) return false;
  if (!Array.isArray(inventory.managed_files)) return false;
  for (const managed of inventory.managed_files) {
    if (!managed || typeof managed !== "object" || Array.isArray(managed)) return false;
    if (typeof managed.path !== "string" || managed.path.length === 0) return false;
    if (typeof managed.sha256 !== "string" || !HEX64.test(managed.sha256)) return false;
  }
  return true;
}

export function removeReleaseByInventory(releaseDir, releasesRoot) {
  const realRoot = realpathSync(releasesRoot);
  const expected = resolve(realRoot, basename(resolve(releaseDir)));
  let realRelease;
  try {
    realRelease = realpathSync(releaseDir);
  } catch {
    return { status: "removed", preserved: [], unsafe: [] };
  }
  if (realRelease !== expected) {
    return { status: "preserved-redirected", preserved: [], unsafe: [] };
  }
  const inventory = readInventory(releaseDir);
  if (!inventory || !validateInventory(inventory)) {
    return { status: "preserved-invalid-inventory", preserved: [], unsafe: [] };
  }
  const divergentPaths = new Set();
  const unsafe = [];
  for (const managed of inventory.managed_files ?? []) {
    const path = String(managed.path ?? "");
    const file = join(releaseDir, path);
    if (!existsSync(file)) continue;
    const realFile = realpathSync(file);
    if (realFile !== realRelease && !realFile.startsWith(realRelease + "/")) {
      unsafe.push(path);
      continue;
    }
    if (typeof managed.sha256 === "string" && sha256File(file) !== managed.sha256) {
      divergentPaths.add(path);
    }
  }
  if (unsafe.length > 0) {
    return { status: "preserved-unsafe", preserved: [...divergentPaths], unsafe };
  }
  for (const managed of inventory.managed_files ?? []) {
    const path = String(managed.path ?? "");
    if (divergentPaths.has(path)) continue;
    rmSync(join(releaseDir, path), { force: true });
  }
  rmSync(join(releaseDir, "inventory.json"), { force: true });
  rmEmptyTree(releaseDir, resolve(releasesRoot));
  return { status: "removed", preserved: [...divergentPaths], unsafe: [] };
}
