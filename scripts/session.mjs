#!/usr/bin/env node

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, lstatSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateProfileDocument, checkSecretsResolved, assertNoSecretValue } from "./validate-profile.mjs";
import { distributionConfig } from "./generate-config.mjs";
import { findWorkspaceViolations, selectAuthEntries, shouldImportStoredAuth, verifySessionRoots } from "./admission.mjs";

class SessionRefused extends Error {
  constructor(message, code = 2) {
    super(message);
    this.code = code;
  }
}

function usage() {
  console.error("usage: session.mjs --session <dir> --mode <review|export> --prompt <text> [--seed-state <file>] [--keep-home]");
  process.exit(2);
}

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : null;
};
const VALUE_FLAGS = new Set(["--session", "--mode", "--prompt", "--seed-state"]);
const valuePositions = new Set();
for (let i = 2; i < process.argv.length; i++) {
  if (VALUE_FLAGS.has(process.argv[i])) valuePositions.add(i + 1);
}
const sessionDir = arg("--session") ? resolve(arg("--session")) : null;
const mode = arg("--mode");
const prompt = arg("--prompt");
const seedState = arg("--seed-state");
const keepHome = process.argv.some((token, i) => token === "--keep-home" && !valuePositions.has(i));

if (!sessionDir || !mode || !prompt) usage();
if (mode !== "review" && mode !== "export") {
  throw new SessionRefused(`unknown mode "${mode}" (review = read-only by default, export = explicit deliverable write)`);
}
if (prompt.startsWith("-")) {
  throw new SessionRefused("prompt must not look like an option (no CLI flags are passed through to the engine)");
}

const control = join(sessionDir, "control");
const workspace = join(sessionDir, "workspace");
const output = join(sessionDir, "output");
const admissionPath = join(control, "admission.json");
const profilePath = join(control, "profile.json");

const rootViolations = verifySessionRoots(sessionDir, { control, workspace, output });
if (rootViolations.length > 0) {
  console.error(`${sessionDir}: session roots are not physically in place at launch:`);
  for (const violation of rootViolations) console.error(`  ${violation}`);
  process.exit(2);
}

if (!existsSync(admissionPath) || !existsSync(profilePath)) {
  throw new SessionRefused(`${sessionDir}: not a prepared session (missing control/admission.json) — run scripts/prepare-workspace.mjs first`);
}

let admission;
try {
  admission = JSON.parse(readFileSync(admissionPath, "utf8"));
} catch {
  throw new SessionRefused(`${admissionPath}: invalid admission record`);
}
if (admission.built_by !== "scripts/prepare-workspace.mjs") {
  throw new SessionRefused(`${admissionPath}: admission record was not produced by scripts/prepare-workspace.mjs`);
}
if (admission.uncontrolled_content_refused?.length > 0 || admission.workspace_dir !== "workspace" || admission.control_dir !== "control") {
  throw new SessionRefused(`${admissionPath}: admission conditions are no longer satisfied`);
}

let profile;
try {
  profile = JSON.parse(readFileSync(profilePath, "utf8"));
} catch {
  throw new SessionRefused(`${profilePath}: invalid profile`);
}
const validated = validateProfileDocument(profile);
for (const message of validated.errors) console.error(`${profilePath}: ${message}`);
if (!validated.valid) process.exit(1);
if (resolve(profile.workdir) !== resolve(workspace)) {
  throw new SessionRefused(`${profilePath}: profile workdir does not match the prepared workspace`);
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
if (!launch) {
  throw new SessionRefused(`${profilePath}: no provider.launch — a session cannot run without a pinned provider (provider_id/model_id/runtime must be declared in the profile)`);
}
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

let exitCode = 0;
let homeDisposed = false;
const home = mkdtempSync(join(tmpdir(), "tomoe-session-home-"));
const disposeHome = () => {
  if (!homeDisposed && !keepHome) {
    rmSync(home, { recursive: true, force: true });
  }
  homeDisposed = true;
};

try {
  const dataDir = join(home, ".local/share/opencode");
  const configDir = join(home, ".config/opencode");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(configDir, { recursive: true });

  const isFictive = profile.provider?.adapter === "fictive";

  if (isFictive) {
    console.log(`session: fictive adapter — no credentials are read or imported`);
  } else if (shouldImportStoredAuth(launch)) {
    const homeDir = process.env.HOME && existsSync(process.env.HOME) ? realpathSync(process.env.HOME) : null;
    const realHomeAuth = homeDir ? join(homeDir, ".local/share/opencode/auth.json") : null;
    if (realHomeAuth && existsSync(realHomeAuth)) {
      let authDocument = null;
      try {
        authDocument = JSON.parse(readFileSync(realHomeAuth, "utf8"));
      } catch {
        console.error("session: ambient auth.json is unreadable — continuing without stored credentials");
      }
      const selected = selectAuthEntries(authDocument, launch.provider_id);
      if (selected) {
        writeFileSync(join(dataDir, "auth.json"), JSON.stringify(selected, null, 2) + "\n");
        console.log(`session: auth narrowed to the selected provider "${launch.provider_id}"`);
      }
    }
  } else {
    console.log(`session: provider configured by environment references — no stored credentials are imported`);
  }

  if (seedState) {
    if (!existsSync(seedState)) {
      throw new SessionRefused(`${seedState}: seed-state file is missing`);
    }
    cpSync(seedState, join(dataDir, "seeded-state.txt"));
  }

  const runtimeConfig = distributionConfig(profile, { readOnly: mode === "review" });
  const runtimePath = join(configDir, "opencode.json");
  const runtimeContents = JSON.stringify(runtimeConfig, null, 2) + "\n";
  try {
    assertNoSecretValue(profile, runtimeContents, process.env, runtimeRefs);
  } catch {
    throw new SessionRefused("a resolved secret value leaked into the runtime config", 1);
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
  let engineCommand;
  let engineArgs;
  if (isFictive) {
    const fictiveEngine = join(dirname(fileURLToPath(import.meta.url)), "..", "adapters", "fictive", "engine.mjs");
    if (!existsSync(fictiveEngine)) {
      throw new SessionRefused(`the fictive adapter engine is missing from the distribution (${fictiveEngine})`);
    }
    engineCommand = process.execPath;
    engineArgs = [fictiveEngine];
    childEnv.TOMOE_MODEL_ID = launch?.model_id ?? "fictive-model";
  } else {
    const engine = (() => {
      if (!process.env.TOMOE_OPENCODE) return "opencode";
      const enginePath = resolve(process.env.TOMOE_OPENCODE);
      if (!existsSync(enginePath)) {
        throw new SessionRefused(`the engine path from TOMOE_OPENCODE does not exist: ${enginePath}`);
      }
      return enginePath;
    })();
    engineCommand = engine;
    engineArgs = [];
  }
  const child = spawnSync(engineCommand, [...engineArgs, "run", ...(isFictive ? [] : ["--format", "json"]), prompt], { cwd: workspace, env: childEnv, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const stdout = child.stdout ?? "";
  const stderr = child.stderr ?? "";

  const stripAnsi = (text) => text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  const expectedModel = launch?.model_id ?? "";
  const diagnosticsLines = [];
  let report = "";
  let modelReported = null;
  let modelVerified = false;
  let modelVerification = "pinned-config";
  let engineRefused = null;

  if (isFictive) {
    const plainStdout = stripAnsi(stdout);
    const headerRegex = /^> build · (\S+)[^\n]*\n?/;
    modelReported = plainStdout.match(headerRegex)?.[1] ?? null;
    modelVerified = expectedModel !== "" && modelReported === expectedModel;
    modelVerification = "engine-header";
    if (expectedModel !== "" && !modelVerified) {
      console.error(`session: REFUSING silent fallback — the engine reported model "${modelReported ?? "none"}", expected "${expectedModel}". The distribution config was not honored.`);
    }
    const headerInStdout = plainStdout.match(headerRegex);
    report = (headerInStdout ? plainStdout.slice(headerInStdout.index + headerInStdout[0].length) : plainStdout).trim();
  } else {
    for (const line of stdout.split("\n")) {
      const trimmed = line.trim();
      if (trimmed === "") continue;
      let event;
      try {
        event = JSON.parse(trimmed);
      } catch {
        diagnosticsLines.push(line);
        continue;
      }
      if (event.type === "error") {
        engineRefused = typeof event.error?.message === "string" ? event.error.message : JSON.stringify(event.error ?? event);
        continue;
      }
      if (event.type === "text" && typeof event.part?.text === "string") {
        report += event.part.text;
        continue;
      }
      diagnosticsLines.push(line);
    }
    report = stripAnsi(report).trim();
    modelVerified = false;
  }
  if (engineRefused) {
    console.error(`session: the engine refused the run: ${engineRefused}`);
  }

  const exitOk = (child.status ?? 1) === 0;
  const succeeded = exitOk && (isFictive ? modelVerified && report.length > 0 : engineRefused === null && report.length > 0);
  if (report.length > 0) {
    process.stdout.write(report + "\n");
  }

  mkdirSync(output, { recursive: true });
  const diagnostics = [stderr.trim() !== "" ? stderr : null, ...diagnosticsLines].filter((part) => part !== null).join("\n");
  if (diagnostics.trim() !== "") {
    writeFileSync(join(output, "diagnostics.log"), diagnostics.endsWith("\n") ? diagnostics : diagnostics + "\n");
  }
  if (mode === "review" && succeeded) {
    writeFileSync(join(output, "review.md"), report + "\n");
  }
  writeFileSync(join(output, "result.json"), JSON.stringify({
    status: succeeded ? "success" : "failed",
    exit_code: child.status ?? 1,
    model_expected: expectedModel,
    model_reported: modelReported,
    model_verification: modelVerification,
    report_empty: report.length === 0,
    recorded_at: new Date().toISOString(),
    recorded_at_epoch_ms: Date.now(),
  }, null, 2) + "\n");

  if (mode === "review") {
    if (succeeded) {
      console.log(`session: review result recorded to output/review.md`);
    } else {
      const modelNote = isFictive ? `model ${modelVerified ? "verified" : "not verified"}` : "model pinned by the locked config (engine-reported identity unavailable in this format)";
      console.error(`session: no review result recorded (exit ${child.status ?? 1}, ${modelNote}, report ${report.length === 0 ? "empty" : "non-empty"}) — see output/result.json and output/diagnostics.log`);
    }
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
  if (mode === "review" && !succeeded) {
    exitCode = (child.status ?? 1) !== 0 ? child.status : 1;
  } else {
    exitCode = child.status ?? 1;
  }
} finally {
  disposeHome();
}

process.exit(exitCode);
