#!/usr/bin/env node

import { existsSync, mkdirSync, readdirSync, readFileSync, cpSync, lstatSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { validateProfileDocument, checkSecretsResolved } from "./validate-profile.mjs";

const profilePathIndex = process.argv.indexOf("--profile");
const repoIndex = process.argv.indexOf("--repo");
const outIndex = process.argv.indexOf("--out");

function usage() {
  console.error("usage: prepare-workspace.mjs --profile <profile.json> --repo <repo> --out <dir>");
  process.exit(2);
}
if (profilePathIndex < 0 || repoIndex < 0 || outIndex < 0) usage();

const profilePath = resolve(process.argv[profilePathIndex + 1]);
const repo = resolve(process.argv[repoIndex + 1]);
const out = resolve(process.argv[outIndex + 1]);

let profile;
try {
  profile = JSON.parse(readFileSync(profilePath, "utf8"));
} catch {
  console.error(`${profilePath}: invalid JSON`);
  process.exit(2);
}
const result = validateProfileDocument(profile);
for (const message of result.errors) console.error(`${profilePath}: ${message}`);
if (!result.valid) process.exit(1);
if (!existsSync(repo) || !existsSync(join(repo, ".git"))) {
  console.error(`${repo}: not a git repository`);
  process.exit(2);
}

const tracked = execFileSync("git", ["-C", repo, "ls-files", "-z"], { maxBuffer: 64 * 1024 * 1024 })
  .toString()
  .split("\0")
  .filter(Boolean);

const refusedSymlinks = [];
const skippedExecutableConfigs = [];
const files = [];
for (const entry of tracked) {
  const absolute = join(repo, entry);
  const stat = lstatSync(absolute);
  if (stat.isSymbolicLink()) {
    refusedSymlinks.push(entry);
    continue;
  }
  if (entry === ".opencode" || entry.startsWith(".opencode/")) {
    skippedExecutableConfigs.push(entry);
    continue;
  }
  if (!stat.isFile()) {
    refusedSymlinks.push(`${entry} (not a regular file)`);
    continue;
  }
  files.push(entry);
}

if (refusedSymlinks.length > 0) {
  console.error(`${repo}: refusing to build a workspace from uncontrolled links:`);
  for (const entry of refusedSymlinks) console.error(`  ${entry}`);
  process.exit(1);
}

const workspace = resolve(out, "workspace");
mkdirSync(join(workspace, ...relative(resolve(profile.workdir), resolve(profile.deliverables_dir)).split("/")), { recursive: true });

for (const entry of files) {
  const target = join(workspace, entry);
  mkdirSync(join(target, ".."), { recursive: true });
  cpSync(join(repo, entry), target);
}

const diffPath = join(workspace, "review-input.diff");
const diff = execFileSync("git", ["-C", repo, "diff", "HEAD"], { maxBuffer: 64 * 1024 * 1024 }).toString();
writeFileSync(diffPath, diff);

const workspaceProfile = {
  ...profile,
  workdir: workspace,
  deliverables_dir: join(workspace, relative(resolve(profile.workdir), resolve(profile.deliverables_dir))),
};
writeFileSync(resolve(out, "profile.json"), JSON.stringify(workspaceProfile, null, 2) + "\n");

const admission = {
  built_by: "scripts/prepare-workspace.mjs",
  repository: repo,
  tracked_files_copied: files.length,
  executable_configs_excluded: skippedExecutableConfigs,
  symlinks_refused: refusedSymlinks,
  review_diff: relative(workspace, diffPath),
  original_repository_write_access: "none",
};
writeFileSync(resolve(out, "admission.json"), JSON.stringify(admission, null, 2) + "\n");

console.log(`workspace: ${workspace}`);
console.log(`profile:   ${resolve(out, "profile.json")}`);
console.log(`files:     ${files.length} copied, ${skippedExecutableConfigs.length} executable config(s) excluded, ${refusedSymlinks.length} link(s) refused`);
