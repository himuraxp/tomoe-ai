#!/usr/bin/env node

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateProfileDocument, checkSecretsResolved } from "./validate-profile.mjs";

const DUAL_CONTROL_PERMISSIONS = (workdir, deliverables) => [
  { action: "read", resource: "*.env", effect: "deny" },
  { action: "read", resource: "*.env.*", effect: "deny" },
  { action: "edit", resource: "*", effect: "deny" },
  { action: "edit", resource: `${deliverables}/*`, effect: "allow" },
  { action: "shell", resource: "*", effect: "deny" },
  { action: "external_directory", resource: "*", effect: "deny" },
  { action: "webfetch", resource: "*", effect: "deny" },
  { action: "websearch", resource: "*", effect: "deny" },
  { action: "subagent", resource: "*", effect: "deny" },
];

function distributionConfig(profile) {
  return {
    $schema: "https://opencode.ai/config.json",
    share: "disabled",
    plugins: ["-*"],
    mcp: {},
    model: `${profile.provider.adapter}/${profile.provider.model}`,
    permissions: DUAL_CONTROL_PERMISSIONS(resolve(profile.workdir), resolve(profile.deliverables_dir)),
  };
}

const profilePath = process.argv[2];
const outIndex = process.argv.indexOf("--out");
const outDir = outIndex > -1 ? process.argv[outIndex + 1] : null;

if (!profilePath || !outDir) {
  console.error("usage: generate-config.mjs <profile.json> --out <dir>");
  process.exit(2);
}

const profile = JSON.parse(readFileSync(profilePath, "utf8"));
const result = validateProfileDocument(profile);
for (const message of result.errors) console.error(`${profile.name ?? profilePath}: ${message}`);
if (!result.valid) process.exit(1);

const missing = checkSecretsResolved(profile);
for (const entry of missing) {
  console.error(`${profile.name}: secret for ${entry.key} is not resolved (missing environment variable ${entry.ref})`);
}
if (missing.length > 0) process.exit(1);

mkdirSync(outDir, { recursive: true });
const configPath = resolve(outDir, "opencode.json");
const contents = JSON.stringify(distributionConfig(profile), null, 2) + "\n";

for (const secret of Object.values(profile.secrets ?? {})) {
  if (typeof secret.value === "string" && contents.includes(secret.value)) {
    console.error("a secret value leaked into the generated config");
    process.exit(1);
  }
}

writeFileSync(configPath, contents);
console.log(`config written to ${configPath}`);
for (const [key, secret] of Object.entries(profile.secrets ?? {})) {
  if (secret.source === "env") console.log(`export ${secret.ref}=<value from your secret manager>  # ${key}`);
  else console.log(`secret ${key} is resolved from the keyring entry ${secret.ref}`);
}
