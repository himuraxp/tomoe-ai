#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { validateProfileDocument, checkSecretsResolved } from "./validate-profile.mjs";

const workspaceIndex = process.argv.indexOf("--workspace");
const restIndex = process.argv.indexOf("--");

function usage() {
  console.error("usage: launch.mjs --workspace <dir> [-- <opencode run args>]");
  process.exit(2);
}
if (workspaceIndex < 0) usage();
const workspace = resolve(process.argv[workspaceIndex + 1]);
const passthrough = restIndex > -1 ? process.argv.slice(restIndex + 1) : [];

let profilePath = resolve(workspace, "profile.json");
if (!existsSync(profilePath)) profilePath = resolve(workspace, "..", "profile.json");
if (!existsSync(profilePath)) {
  console.error(`${workspace}: no profile.json — run scripts/prepare-workspace.mjs first`);
  process.exit(2);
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

if (profile.provider.adapter === "fictive") {
  console.error(`${profilePath}: the fictive adapter does not launch OpenCode sessions (no network access by design)`);
  process.exit(1);
}

const missing = checkSecretsResolved(profile);
for (const entry of missing) {
  console.error(`${profilePath}: secret for ${entry.key} is not resolved (missing environment variable ${entry.ref})`);
}
if (missing.length > 0) process.exit(1);

if (!existsSync(workspace)) {
  console.error(`${workspace}: workspace is missing — run scripts/prepare-workspace.mjs first`);
  process.exit(2);
}

const OVERRIDE_ENV_VARS = ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT"];

for (const name of OVERRIDE_ENV_VARS) {
  if (name in process.env) {
    console.error(`launch: ignoring ambient override ${name}`);
    delete process.env[name];
  }
}

console.log(`launching OpenCode in ${workspace} (model pinned by the distribution config)`);
const child = spawnSync("opencode", ["run", ...passthrough], {
  cwd: workspace,
  stdio: "inherit",
});
process.exit(child.status ?? 1);
