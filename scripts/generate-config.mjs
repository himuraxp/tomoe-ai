#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { validateProfileDocument, checkSecretsResolved } from "./validate-profile.mjs";

const DUAL_CONTROL_PERMISSIONS = (workdir, deliverables) => {
  const deliverablesGlob = `${relative(resolve(workdir), resolve(deliverables))}/**`;
  return [
    { action: "read", resource: "*.env", effect: "deny" },
    { action: "read", resource: "*.env.*", effect: "deny" },
    { action: "edit", resource: "*", effect: "deny" },
    { action: "edit", resource: deliverablesGlob, effect: "allow" },
    { action: "shell", resource: "*", effect: "deny" },
    { action: "external_directory", resource: "*", effect: "deny" },
    { action: "webfetch", resource: "*", effect: "deny" },
  ];
};

const DISTRIBUTION_POLICIES = [
  { action: "plugin.use", resource: "*", effect: "deny" },
  { action: "mcp.use", resource: "*", effect: "deny" },
];

function distributionConfig(profile) {
  const config = {
    $schema: "https://opencode.ai/config.json",
    share: "disabled",
    mcp: {},
    permissions: DUAL_CONTROL_PERMISSIONS(resolve(profile.workdir), resolve(profile.deliverables_dir)),
    policies: DISTRIBUTION_POLICIES,
  };
  const launch = profile.provider?.launch;
  if (launch) {
    config.model = `${launch.provider_id}/${launch.model_id}`;
  }
  return config;
}

function projectConfig(profile) {
  return {
    $schema: "https://opencode.ai/config.json",
    permissions: DUAL_CONTROL_PERMISSIONS(resolve(profile.workdir), resolve(profile.deliverables_dir)),
    policies: DISTRIBUTION_POLICIES,
  };
}

const profilePath = process.argv[2];
const outIndex = process.argv.indexOf("--out");
const outDir = outIndex > -1 ? process.argv[outIndex + 1] : null;
const projectTarget = process.argv.includes("--project");

if (!profilePath || !outDir) {
  console.error("usage: generate-config.mjs <profile.json> --out <dir> [--project]");
  process.exit(2);
}

let profile;
try {
  profile = JSON.parse(readFileSync(profilePath, "utf8"));
} catch {
  console.error(`${profilePath}: invalid JSON`);
  process.exit(2);
}
if (typeof profile !== "object" || profile === null || Array.isArray(profile)) {
  console.error(`${profilePath}: profile must be a JSON object`);
  process.exit(2);
}
const result = validateProfileDocument(profile);
for (const message of result.errors) console.error(`${profilePath}: ${message}`);
if (!result.valid) process.exit(1);

for (const [key, secret] of Object.entries(profile.secrets ?? {})) {
  if (secret && secret.source === "keyring") {
    console.error(`${profilePath}: secret "${key}" uses keyring, which is not resolvable in V0; use "env"`);
    process.exit(1);
  }
}

const missing = checkSecretsResolved(profile);
for (const entry of missing) {
  console.error(`${profilePath}: secret for ${entry.key} is not resolved (missing environment variable ${entry.ref})`);
}
if (missing.length > 0) process.exit(1);

if (profile.provider.adapter === "openai-compatible" && !profile.provider.launch) {
  console.error(`${profilePath}: openai-compatible profiles must declare provider.launch {provider_id, model_id} to pin the session model`);
  process.exit(1);
}

const realWorkdir = existsSync(profile.workdir) ? realpathSync(profile.workdir) : null;
const realDeliverables = existsSync(profile.deliverables_dir) ? realpathSync(profile.deliverables_dir) : null;
if (realWorkdir && realDeliverables && realDeliverables !== realWorkdir && !realDeliverables.startsWith(realWorkdir + "/")) {
  console.error(`${profilePath}: deliverables_dir resolves outside workdir on the filesystem`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
const configPath = resolve(outDir, "opencode.json");
const contents = JSON.stringify(projectTarget ? projectConfig(profile) : distributionConfig(profile), null, 2) + "\n";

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
}
