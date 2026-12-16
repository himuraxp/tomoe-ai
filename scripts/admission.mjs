import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";

export const RUNTIME_CONFIG_NAMES = new Set(["opencode.json", "opencode.jsonc"]);
export const CONTROL_NAMES = new Set(["admission.json", "profile.json", "opencode.json", "opencode.jsonc"]);

export function isExcludedRuntimeConfig(entry) {
  if (entry.split("/").includes(".opencode")) return true;
  if (!entry.includes("/") && RUNTIME_CONFIG_NAMES.has(entry.split("/").pop())) return true;
  return false;
}

export function isControlFileName(entry) {
  return !entry.includes("/") && CONTROL_NAMES.has(entry.split("/").pop());
}

export function scanRepositoryFiles(repo) {
  const root = realpathSync(repo);
  const refused = [];
  const excluded = [];
  const files = [];
  const tracked = execGitLsFiles(root);
  for (const entry of tracked) {
    if (isExcludedRuntimeConfig(entry)) {
      excluded.push(`${entry} (executable project config)`);
      continue;
    }
    const absolute = join(root, entry);
    const stat = lstatSync(absolute);
    if (stat.isSymbolicLink()) {
      refused.push(`${entry} (symbolic link)`);
      continue;
    }
    if (!stat.isFile()) {
      refused.push(`${entry} (not a regular file)`);
      continue;
    }
    const realSource = realpathSync(absolute);
    if (realSource !== join(root, entry) && !realSource.startsWith(root + "/")) {
      refused.push(`${entry} (resolves outside the repository root)`);
      continue;
    }
    if (isControlFileName(entry)) {
      refused.push(`${entry} (Tomoe control file name, refused from a repository)`);
      continue;
    }
    files.push({ entry, absolute });
  }
  return { root, files, excluded, refused };
}

function execGitLsFiles(root) {
  return execFileSync("git", ["-C", root, "ls-files", "-z"], { maxBuffer: 64 * 1024 * 1024 })
    .toString()
    .split("\0")
    .filter(Boolean);
}

export function findSymlinks(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        found.push(absolute);
      } else if (entry.isDirectory()) {
        walk(absolute);
      }
    }
  };
  walk(root);
  return found;
}

export function findWorkspaceViolations(workspace) {
  const violations = [];
  for (const link of findSymlinks(workspace)) violations.push(`symlink: ${relative(workspace, link)}`);
  if (existsSync(join(workspace, ".git"))) violations.push("a .git directory exists in the workspace");
  for (const name of CONTROL_NAMES) {
    if (existsSync(join(workspace, name))) violations.push(`control file in workspace: ${name}`);
  }
  for (const dir of findNestedRuntimeConfigDirs(workspace)) {
    violations.push(`executable project config directory in workspace: ${relative(workspace, dir)}/`);
  }
  return violations;
}

function findNestedRuntimeConfigDirs(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const absolute = join(dir, entry.name);
      if (entry.isDirectory() && entry.name === ".opencode") {
        found.push(absolute);
      } else if (entry.isDirectory()) {
        walk(absolute);
      }
    }
  };
  walk(root);
  return found;
}

export function selectAuthEntries(authDocument, providerId) {
  if (!authDocument || typeof authDocument !== "object" || Array.isArray(authDocument)) return null;
  if (!(providerId in authDocument)) return null;
  const entry = authDocument[providerId];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  return { [providerId]: entry };
}

export function shouldImportStoredAuth(launch) {
  return Boolean(launch?.provider_id) && !launch.runtime;
}

export function verifySessionRoots(sessionDir, roots) {
  const sessionRoot = realpathSync(sessionDir);
  const violations = [];
  for (const [name, path] of Object.entries(roots)) {
    if (!existsSync(path)) {
      violations.push(`missing session root: ${name}`);
      continue;
    }
    const real = realpathSync(path);
    if (real !== join(sessionRoot, name)) {
      violations.push(`${name} does not resolve to its place in the session directory (${real})`);
    }
  }
  return violations;
}
