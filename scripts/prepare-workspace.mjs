#!/usr/bin/env node

import { existsSync, mkdirSync, cpSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { validateProfileDocument } from "./validate-profile.mjs";
import { scanRepositoryFiles } from "./admission.mjs";

function usage() {
  console.error("usage: prepare-workspace.mjs --profile <profile.json> --repo <repo> --out <session-dir>");
  process.exit(2);
}

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? resolve(process.argv[i + 1]) : null;
};
const profilePath = arg("--profile");
const repoArg = arg("--repo");
const out = arg("--out");
if (!profilePath || !repoArg || !out) usage();

if (existsSync(out)) {
  console.error(`${out}: refusing to build: the session directory must be new (destination is never reused)`);
  process.exit(1);
}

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
if (!existsSync(repoArg) || !existsSync(join(repoArg, ".git"))) {
  console.error(`${repoArg}: not a git repository`);
  process.exit(2);
}

const repo = realpathSync(repoArg);
const control = join(out, "control");
const workspace = join(out, "workspace");
const output = join(out, "output");

const scan = scanRepositoryFiles(repo);
const { files } = scan;
const excluded = scan.excluded;
const refused = scan.refused;

if (refused.length > 0) {
  console.error(`${repo}: refusing to build a workspace from uncontrolled content:`);
  for (const entry of refused) console.error(`  ${entry}`);
  process.exit(1);
}

mkdirSync(control, { recursive: true });
mkdirSync(output, { recursive: true });
mkdirSync(join(workspace, ...relative(resolve(profile.workdir), resolve(profile.deliverables_dir)).split("/")), { recursive: true });

for (const { entry, absolute } of files) {
  const target = join(workspace, entry);
  mkdirSync(join(target, ".."), { recursive: true });
  cpSync(absolute, target);
}

const diff = execFileSync("git", ["-C", repo, "diff", "HEAD"], { maxBuffer: 64 * 1024 * 1024 }).toString();
writeFileSync(join(workspace, "review-input.diff"), diff);

const sessionProfile = {
  ...profile,
  workdir: workspace,
  deliverables_dir: join(workspace, relative(resolve(profile.workdir), resolve(profile.deliverables_dir))),
};
writeFileSync(join(control, "profile.json"), JSON.stringify(sessionProfile, null, 2) + "\n");

const admission = {
  built_by: "scripts/prepare-workspace.mjs",
  repository: repo,
  tracked_files_copied: files.length,
  executable_configs_excluded: excluded,
  uncontrolled_content_refused: refused,
  control_dir: "control",
  workspace_dir: "workspace",
  output_dir: "output",
  review_diff: "review-input.diff",
  original_repository_write_access: "none",
  built_at: new Date().toISOString(),
};
writeFileSync(join(control, "admission.json"), JSON.stringify(admission, null, 2) + "\n");

console.log(`session:    ${out}`);
console.log(`workspace:  ${workspace}`);
console.log(`control:    ${control}`);
console.log(`files:      ${files.length} copied, ${excluded.length} executable config(s) excluded, ${refused.length} content refused`);
