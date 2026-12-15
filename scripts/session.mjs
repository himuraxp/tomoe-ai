#!/usr/bin/env node

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, lstatSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { validateProfileDocument, checkSecretsResolved, assertNoSecretValue } from "./validate-profile.mjs";
import { distributionConfig } from "./generate-config.mjs";
import { findWorkspaceViolations, selectAuthEntries } from "./admission.mjs";

function usage() {
  console.error("usage: session.mjs --session <dir> --mode <review|export> --prompt <text> [--seed-state <file>] [--keep-home]");
  process.exit(2);
}

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
};
const sessionDir = arg("--session") ? resolve(arg("--session")) : null;
const mode = arg("--mode");
const prompt = arg("--prompt");
const seedState = arg("--seed-state");
const keepHome = process.argv.includes("--keep-home");

if (!sessionDir || !mode || !prompt) usage();
if (mode !== "review" && mode !== "export") {
  console.error(`session: unknown mode "${mode}" (review = read-only by default, export = explicit deliverable write)`);
  process.exit(2);
}
if (prompt.startsWith("-")) {
  console.error("session: prompt must not look like an option (no CLI flags are passed through to the engine)");
  process.exit(2);
}

const control = join(sessionDir, "control");
const workspace = join(sessionDir, "workspace");
const output = join(sessionDir, "output");
const admissionPath = join(control, "admission.json");
const profilePath = join(control, "profile.json");

if (!existsSync(admissionPath) || !existsSync(profilePath)) {
  console.error(`${sessionDir}: not a prepared session (missing control/admission.json) — run scripts/prepare-workspace.mjs first`);
  process.exit(2);
}

let admission;
try {
  admission = JSON.parse(readFileSync(admissionPath, "utf8"));
} catch {
  console.error(`${admissionPath}: invalid admission record`);
  process.exit(2);
}
if (admission.built_by !== "scripts/prepare-workspace.mjs") {
  console.error(`${admissionPath}: admission record was not produced by scripts/prepare-workspace.mjs`);
  process.exit(2);
}
if (admission.uncontrolled_content_refused?.length > 0 || admission.workspace_dir !== "workspace" || admission.control_dir !== "control") {
  console.error(`${admissionPath}: admission conditions are no longer satisfied`);
  process.exit(2);
}
if (!existsSync(workspace)) {
  console.error(`${sessionDir}: admission is stale (workspace missing)`);
  process.exit(2);
}

let profile;
try {
  profile = JSON.parse(readFileSync(profilePath, "utf8"));
} catch {
  console.error(`${profilePath}: invalid profile`);
  process.exit(2);
}
const result = validateProfileDocument(profile);
for (const message of result.errors) console.error(`${profilePath}: ${message}`);
if (!result.valid) process.exit(1);
if (resolve(profile.workdir) !== resolve(workspace)) {
  console.error(`${profilePath}: profile workdir does not match the prepared workspace`);
  process.exit(2);
}

const violations = findWorkspaceViolations(workspace);
if (violations.length > 0) {
  console.error(`${workspace}: admission re-check failed at launch:`);
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(2);
}

const missing = checkSecretsResolved(profile);
for (const entry of missing) {
  console.error(`${profilePath}: secret for ${entry.key} is not resolved (missing environment variable ${entry.ref})`);
}
if (missing.length > 0) process.exit(1);

const launch = profile.provider?.launch;
const runtimeRefs = launch?.runtime ? [launch.runtime.base_url_env, launch.runtime.api_key_env] : [];
for (const ref of runtimeRefs) {
  if (!(ref in process.env)) {
    console.error(`${profilePath}: runtime reference ${ref} is not resolved (missing environment variable)`);
    process.exit(1);
  }
}

for (const [key, secret] of Object.entries(profile.secrets ?? {})) {
  if (secret && secret.source === "keyring") {
    console.error(`${profilePath}: secret "${key}" uses keyring, which is not resolvable in V0; use "env"`);
    process.exit(1);
  }
}

for (const name of ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT"]) {
  if (name in process.env) {
    console.error(`session: ignoring ambient override ${name}`);
  }
}

const home = mkdtempSync(join(tmpdir(), "tomoe-session-home-"));
let homeDisposed = false;
const disposeHome = () => {
  if (!homeDisposed && !keepHome) {
    rmSync(home, { recursive: true, force: true });
  }
  homeDisposed = true;
};
const exitAfterHome = (code) => {
  disposeHome();
  process.exit(code);
};

const dataDir = join(home, ".local/share/opencode");
const configDir = join(home, ".config/opencode");
mkdirSync(dataDir, { recursive: true });
mkdirSync(configDir, { recursive: true });

if (launch?.provider_id) {
  const homeDir = process.env.HOME && existsSync(process.env.HOME) ? realpathSync(process.env.HOME) : null;
  const realHomeAuth = homeDir ? join(homeDir, ".local/share/opencode/auth.json") : null;
  if (realHomeAuth && existsSync(realHomeAuth)) {
    let authDocument = null;
    try {
      authDocument = JSON.parse(readFileSync(realHomeAuth, "utf8"));
    } catch {
      console.error(`session: ambient auth.json is unreadable — continuing without stored credentials`);
    }
    const selected = selectAuthEntries(authDocument, launch.provider_id);
    if (selected) {
      writeFileSync(join(dataDir, "auth.json"), JSON.stringify(selected, null, 2) + "\n");
      console.log(`session: auth narrowed to the selected provider "${launch.provider_id}"`);
    } else {
      console.log(`session: no stored credentials for "${launch.provider_id}" — provider credentials come from the environment references`);
    }
  }
}
if (seedState) {
  if (!existsSync(seedState)) {
    console.error(`${seedState}: seed-state file is missing`);
    exitAfterHome(2);
  }
  cpSync(seedState, join(dataDir, "seeded-state.txt"));
}

const runtimeConfig = distributionConfig(profile, { readOnly: mode === "review" });
const runtimePath = join(configDir, "opencode.json");
const runtimeContents = JSON.stringify(runtimeConfig, null, 2) + "\n";
try {
  assertNoSecretValue(profile, runtimeContents, process.env, runtimeRefs);
} catch {
  console.error("session: a resolved secret value leaked into the runtime config");
  exitAfterHome(1);
}
writeFileSync(runtimePath, runtimeContents);

const childEnv = {
  HOME: home,
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_DATA_HOME: join(home, ".local/share"),
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  TERM: process.env.TERM ?? "dumb",
};
for (const [key, secret] of Object.entries(profile.secrets ?? {})) {
  if (secret.source === "env" && process.env[secret.ref] !== undefined) {
    childEnv[secret.ref] = process.env[secret.ref];
  }
}
for (const ref of runtimeRefs) {
  childEnv[ref] = process.env[ref];
}

console.log(`session: ${mode} mode, model pinned to ${runtimeConfig.model ?? "(none)"}, workspace ${workspace}`);
const child = spawnSync("opencode", ["run", prompt], { cwd: workspace, env: childEnv, encoding: "utf8" });
const engineOutput = `${child.stdout ?? ""}${child.stderr ?? ""}`;
process.stdout.write(engineOutput);

const expectedHeader = `> build · ${launch?.model_id ?? ""}`;
const plainOutput = engineOutput.replace(/\x1b\[[0-9;]*m/g, "");
if (launch?.model_id && !plainOutput.includes(expectedHeader)) {
  const usedModel = (plainOutput.match(/> build · (\S+)/) ?? [])[1] ?? "unknown";
  console.error(`session: REFUSING silent fallback — the engine ran on "${usedModel}" instead of the pinned model "${launch.model_id}". The distribution config was not honored.`);
  exitAfterHome(1);
}

if (mode === "export") {
  const deliverables = resolve(profile.deliverables_dir);
  if (existsSync(deliverables)) {
    for (const entry of readdirSync(deliverables)) {
      const source = join(deliverables, entry);
      if (lstatSync(source).isFile()) {
        mkdirSync(output, { recursive: true });
        cpSync(source, join(output, entry));
        console.log(`session: exported ${entry} to output/`);
      }
    }
  }
}

if (keepHome) {
  console.log(`session: isolated home kept at ${home}`);
}

const status = child.status ?? 1;
disposeHome();
process.exit(status);
