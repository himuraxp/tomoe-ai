#!/usr/bin/env node

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { validateProfileDocument, checkSecretsResolved } from "../scripts/validate-profile.mjs";
import { findWorkspaceViolations, isExcludedRuntimeConfig, selectAuthEntries, shouldImportStoredAuth, verifySessionRoots } from "../scripts/admission.mjs";
import { createAdapter } from "../adapters/fictive/index.mjs";

const root = resolve(import.meta.dirname, "..");
const profiles = (name) => join(root, "examples", "profiles", name);
let failures = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}: ${error.message}`);
  }
}

const load = (name) => JSON.parse(readFileSync(profiles(name), "utf8"));

test("profile-alpha validates", () => {
  const result = validateProfileDocument(load("profile-alpha.json"));
  assert.equal(result.valid, true, result.errors.join("; "));
});

test("profile-beta validates with a launch but carries keyring secrets", () => {
  const result = validateProfileDocument(load("profile-beta.json"));
  assert.equal(result.valid, true, result.errors.join("; "));
  assert.equal(load("profile-beta.json").secrets.api_key.source, "keyring", "beta is the keyring fixture");
});

test("unknown field is rejected", () => {
  const result = validateProfileDocument(load("invalid/unknown-field.json"));
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("unknown field")), result.errors.join("; "));
});

test("loose capability is rejected", () => {
  const result = validateProfileDocument(load("invalid/loose-capabilities.json"));
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("shell")), result.errors.join("; "));
});

test("inline secret value is rejected", () => {
  const result = validateProfileDocument(load("invalid/inline-secret.json"));
  assert.equal(result.valid, false);
  assert.ok(
    result.errors.some((e) => e.startsWith("secrets.api_key")) ||
      result.errors.some((e) => e.includes("unknown field")),
    result.errors.join("; "),
  );
});

test("missing environment secret is reported without any value", () => {
  const profile = load("profile-alpha.json");
  const missing = checkSecretsResolved(profile, {});
  assert.equal(missing.length, 1);
  assert.equal(missing[0].ref, "TOMOE_FICTIVE_API_KEY");
});

test("deliverables_dir outside workdir is rejected", () => {
  const profile = load("profile-alpha.json");
  profile.deliverables_dir = "/tmp/tomoe-somewhere-else";
  const result = validateProfileDocument(profile);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("deliverables_dir")), result.errors.join("; "));
});

test("deliverables_dir equal to workdir is rejected (strict subdirectory)", () => {
  const profile = load("profile-alpha.json");
  profile.deliverables_dir = profile.workdir;
  const result = validateProfileDocument(profile);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("strict subdirectory")), result.errors.join("; "));
});

test("keyring secret is refused by the generator with an explicit message", () => {
  const outDir = mkdtempSync(join(tmpdir(), "tomoe-gen-"));
  try {
    let failed = false;
    try {
      execFileSync(process.execPath, [join(root, "scripts", "generate-config.mjs"), profiles("profile-beta.json"), "--out", outDir], { stdio: "pipe" });
    } catch (error) {
      failed = true;
      const stderr = String(error.stderr ?? "");
      assert.ok(stderr.includes("keyring"), stderr);
      assert.ok(stderr.includes("not resolvable in V0"), stderr);
    }
    assert.equal(failed, true, "generation should refuse keyring secrets");
    assert.ok(!existsSync(join(outDir, "opencode.json")), "no config should be written");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("diagnostics never reproduce profile values (stdout and stderr)", () => {
  const marker = "sk-fake-confidential-marker-314159";
  const dir = mkdtempSync(join(tmpdir(), "tomoe-mark-"));
  try {
    const bad = {
      schema_version: "1.0.0",
      name: marker,
      language: "en",
      provider: { adapter: "fictive", model: marker, base_url: "https://fictive.example/api" },
      workdir: "/tmp/tomoe-mark-work",
      deliverables_dir: "/tmp/tomoe-mark-work/deliverables",
      capabilities: { filesystem_read: "project", filesystem_write: "explicit", shell: "deny", network: "provider-only", mcp: "off", plugins: "off", share: "off" },
      secrets: { api_key: { source: "env", ref: "TOMOE_MARK_KEY" } },
      extra_field: marker,
    };
    const badPath = join(dir, "bad.json");
    writeFileSync(badPath, JSON.stringify(bad, null, 2));
    const probe = (args) => {
      try {
        return execFileSync(process.execPath, args, { stdio: "pipe", env: { ...process.env, TOMOE_MARK_KEY: "x" } }).toString();
      } catch (error) {
        return `${error.stdout ?? ""}${error.stderr ?? ""}`;
      }
    };
    const out1 = probe([join(root, "scripts", "validate-profile.mjs"), badPath]);
    const out2 = probe([join(root, "scripts", "generate-config.mjs"), badPath, "--out", join(dir, "out")]);
    for (const [label, output] of [["validate-profile", out1], ["generate-config", out2]]) {
      assert.ok(!output.includes(marker), `${label} echoed a profile value`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("malformed JSON is reported without content", () => {
  const dir = mkdtempSync(join(tmpdir(), "tomoe-json-"));
  try {
    const badPath = join(dir, "broken.json");
    writeFileSync(badPath, '{"schema_version": "1.0.0", "name": "sk-fake-leak-mar');
    let failed = false;
    try {
      execFileSync(process.execPath, [join(root, "scripts", "generate-config.mjs"), badPath, "--out", join(dir, "out")], { stdio: "pipe" });
    } catch (error) {
      failed = true;
      const stderr = String(error.stderr ?? "");
      assert.ok(stderr.includes("invalid JSON"), stderr);
      assert.ok(!stderr.includes("sk-fake-leak-marker"), "malformed content echoed");
    }
    assert.equal(failed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("generated config contains no secret value", () => {
  const env = { ...process.env, TOMOE_FICTIVE_API_KEY: "fake-secret-value-0123456789" };
  const outDir = mkdtempSync(join(tmpdir(), "tomoe-gen-"));
  try {
    execFileSync(process.execPath, [join(root, "scripts", "generate-config.mjs"), profiles("profile-alpha.json"), "--out", outDir], { env });
    const generated = readFileSync(join(outDir, "opencode.json"), "utf8");
    const parsed = JSON.parse(generated);
    assert.ok(!generated.includes("fake-secret-value-0123456789"), "secret value leaked");
    assert.ok(!generated.includes("TOMOE_FICTIVE_API_KEY"), "secret reference should live in the session environment, not the config");
    assert.equal(parsed.share, "disabled");
    assert.ok(
      parsed.policies.some((p) => p.action === "plugin.use" && p.effect === "deny"),
      "plugin.use must be denied by distribution policies",
    );
    assert.ok(!("model" in parsed), "a fictive profile pins no model: the adapter does not launch sessions");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("openai-compatible profile without launch is refused by the validator and the generator", () => {
  const profile = load("profile-alpha.json");
  profile.provider = { adapter: "openai-compatible", model: "m", base_url: "https://api.example.invalid/v1" };
  const validated = validateProfileDocument(profile);
  assert.equal(validated.valid, false);
  assert.ok(validated.errors.some((e) => e.includes("provider.launch")), validated.errors.join("; "));
  const dir = mkdtempSync(join(tmpdir(), "tomoe-nolaunch-"));
  try {
    const profilePath = join(dir, "no-launch.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    let failed = false;
    try {
      execFileSync(process.execPath, [join(root, "scripts", "generate-config.mjs"), profilePath, "--out", join(dir, "out")], { stdio: "pipe", env: { ...process.env, TOMOE_FICTIVE_API_KEY: "x" } });
    } catch (error) {
      failed = true;
      assert.ok(String(error.stderr ?? "").includes("provider.launch"), String(error.stderr ?? ""));
    }
    assert.equal(failed, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("valid profile with missing secret does not disclose its name (--check-secrets)", () => {
  const marker = "sk-name-marker-confidential-271828";
  const profile = load("profile-alpha.json");
  profile.name = marker;
  const dir = mkdtempSync(join(tmpdir(), "tomoe-missing-"));
  try {
    const profilePath = join(dir, "missing-secret.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    let failed = false;
    try {
      execFileSync(process.execPath, [join(root, "scripts", "validate-profile.mjs"), profilePath, "--check-secrets"], { stdio: "pipe", env: { TOMOE_FICTIVE_API_KEY_ABSENT: "1" } });
    } catch (error) {
      failed = true;
      const stderr = String(error.stderr ?? "");
      assert.ok(stderr.includes("TOMOE_FICTIVE_API_KEY"), stderr);
      assert.ok(!stderr.includes(marker), "check-secrets echoed the profile name");
    }
    assert.equal(failed, true, "a valid profile with an unresolved secret must fail");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolved secret values never appear in the generated config", () => {
  const resolvedValue = "tomoe-resolved-secret-9876543210";
  const env = { ...process.env, TOMOE_FICTIVE_API_KEY: resolvedValue };
  const outDir = mkdtempSync(join(tmpdir(), "tomoe-gen-"));
  try {
    execFileSync(process.execPath, [join(root, "scripts", "generate-config.mjs"), profiles("profile-alpha.json"), "--out", outDir], { env });
    const generated = readFileSync(join(outDir, "opencode.json"), "utf8");
    assert.ok(!generated.includes(resolvedValue), "resolved secret value leaked into the config");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("generated config pins the model from provider.launch", () => {
  const env = { ...process.env, TOMOE_GAMMA_KEY: "fake", TOMOE_EXAMPLE_BASE_URL: "https://gw.example/api", TOMOE_EXAMPLE_KEY: "fake-key-value-12345678" };
  const outDir = mkdtempSync(join(tmpdir(), "tomoe-gen-"));
  try {
    execFileSync(process.execPath, [join(root, "scripts", "generate-config.mjs"), profiles("profile-gamma.json"), "--out", outDir], { env });
    const generated = readFileSync(join(outDir, "opencode.json"), "utf8");
    const parsed = JSON.parse(generated);
    assert.equal(parsed.model, "example/example-model-2");
    assert.ok(!JSON.stringify(parsed).includes("api.example.invalid"), "the abstraction base_url must not leak into the runtime config");
    const runtime = parsed.provider?.example;
    assert.ok(runtime, "the runtime provider must be declared");
    assert.equal(runtime.npm, "@ai-sdk/openai-compatible");
    assert.equal(runtime.options.baseURL, "{env:TOMOE_EXAMPLE_BASE_URL}");
    assert.equal(runtime.options.apiKey, "{env:TOMOE_EXAMPLE_KEY}");
    assert.ok(!generated.includes("https://gw.example/api"), "the resolved base URL value must not appear in the config");
    assert.ok(!generated.includes("fake-key-value-12345678"), "the resolved API key value must not appear in the config");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("generated config denies shell and outside access, allows deliverables writes", () => {
  const env = { ...process.env, TOMOE_FICTIVE_API_KEY: "fake-secret-value-0123456789" };
  const outDir = mkdtempSync(join(tmpdir(), "tomoe-gen-"));
  try {
    execFileSync(process.execPath, [join(root, "scripts", "generate-config.mjs"), profiles("profile-alpha.json"), "--out", outDir], { env });
    const generated = JSON.parse(readFileSync(join(outDir, "opencode.json"), "utf8"));
    const effects = (action, resource = "*") =>
      generated.permissions.filter((r) => r.action === action && (resource === "*" || r.resource === resource)).map((r) => r.effect);
    assert.deepEqual(effects("shell"), ["deny"]);
    assert.deepEqual(effects("external_directory"), ["deny"]);
    assert.deepEqual(effects("webfetch"), ["deny"]);
    const editAll = generated.permissions.find((r) => r.action === "edit" && r.resource === "*");
    assert.equal(editAll.effect, "deny");
    const editDeliverables = generated.permissions.find((r) => r.action === "edit" && r.resource === "deliverables/**");
    assert.equal(editDeliverables.effect, "allow");
    assert.ok(
      !generated.permissions.some((r) => r.action === "edit" && r.resource.startsWith("/")),
      "edit resources are relative to the project root; absolute globs never match on macOS (/var vs /private/var)",
    );
    assert.deepEqual(generated.mcp, {});
    assert.ok(
      generated.policies.some((p) => p.action === "mcp.use" && p.effect === "deny"),
      "mcp.use must be denied by distribution policies",
    );
    assert.ok(!("plugins" in generated), "the plugins blocklist breaks agent resolution; policies are the mechanism");
    assert.ok(!("model" in generated), "the model resolves from the session environment, not the generated config");
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("fictive adapter answers without network", () => {
  const adapter = createAdapter({ model: "fictive-model-1" });
  return adapter.complete([{ role: "user", text: "hello" }]).then((reply) => {
    assert.equal(reply.role, "assistant");
    assert.ok(reply.text.includes("fictive-model-1"));
  });
});

test("fictive adapter refuses a model that is not a non-empty string", () => {
  for (const bad of [undefined, "", 123, {}, null]) {
    assert.throws(() => createAdapter({ model: bad }), /non-empty model string/, `model: ${JSON.stringify(bad)}`);
  }
});

test("auth selection narrows to the pinned provider only", () => {
  const authDocument = {
    openai: { type: "api", key: "sk-other-provider-secret-123456" },
    "tomoe-zen": { type: "api", key: "sk-selected-provider-12345678" },
  };
  const selected = selectAuthEntries(authDocument, "tomoe-zen");
  assert.deepEqual(Object.keys(selected ?? {}), ["tomoe-zen"]);
  assert.ok(!JSON.stringify(selected).includes("sk-other-provider-secret"), "credentials of other providers must not cross the boundary");
  assert.equal(selectAuthEntries(authDocument, "missing-provider"), null);
  assert.equal(selectAuthEntries(null, "tomoe-zen"), null);
  assert.equal(selectAuthEntries("not-an-object", "tomoe-zen"), null);
});

test("stored credentials are never imported for an environment-referenced provider", () => {
  const runtimeLaunch = { provider_id: "tomoe-zen", model_id: "m1", runtime: { npm: "@ai-sdk/openai-compatible", base_url_env: "U", api_key_env: "K" } };
  assert.equal(shouldImportStoredAuth(runtimeLaunch), false, "with runtime references even a pre-existing auth entry for this provider must not be imported");
  assert.equal(shouldImportStoredAuth({ provider_id: "tomoe-zen", model_id: "m1" }), true, "a stored provider without runtime references imports its own entry");
  assert.equal(shouldImportStoredAuth(undefined), false, "no launch, no stored credentials");
  assert.equal(shouldImportStoredAuth({ model_id: "m1" }), false, "no provider_id, no stored credentials");
});

test("session roots are verified physically before use", () => {
  const sessionDir = mkdtempSync(join(tmpdir(), "tomoe-roots-"));
  try {
    mkdirSync(join(sessionDir, "control"), { recursive: true });
    mkdirSync(join(sessionDir, "workspace"), { recursive: true });
    mkdirSync(join(sessionDir, "output"), { recursive: true });
    assert.deepEqual(verifySessionRoots(sessionDir, { control: join(sessionDir, "control"), workspace: join(sessionDir, "workspace"), output: join(sessionDir, "output") }), [], "in-place roots must pass");
    const stranger = mkdtempSync(join(tmpdir(), "tomoe-stranger-"));
    rmSync(join(sessionDir, "output"), { recursive: true, force: true });
    symlinkSync(stranger, join(sessionDir, "output"));
    const violations = verifySessionRoots(sessionDir, { control: join(sessionDir, "control"), workspace: join(sessionDir, "workspace"), output: join(sessionDir, "output") });
    assert.ok(violations.some((v) => v.startsWith("output")), "a redirected root must be refused at launch");
  } finally {
    rmSync(sessionDir, { recursive: true, force: true });
  }
});

test("workspace admission re-check refuses links, control files and runtime configs", () => {
  const dir = mkdtempSync(join(tmpdir(), "tomoe-admission-"));
  try {
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(join(dir, "note.md"), "x\n");
    assert.deepEqual(findWorkspaceViolations(dir), [], "a clean workspace must pass");
    symlinkSync("/etc/hostname", join(dir, "escape.md"));
    writeFileSync(join(dir, "opencode.json"), "{}\n");
    mkdirSync(join(dir, ".opencode"), { recursive: true });
    writeFileSync(join(dir, "profile.json"), "{}\n");
    const violations = findWorkspaceViolations(dir);
    assert.ok(violations.some((v) => v.startsWith("symlink:")), "symlinks must be reported");
    assert.ok(violations.some((v) => v.includes("opencode.json")), "root runtime config must be reported");
    assert.ok(violations.some((v) => v.includes(".opencode/")), "the .opencode directory must be reported");
    assert.ok(violations.some((v) => v.includes("profile.json")), "control files must be reported");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("nested executable configs are excluded and re-checked at any depth", () => {
  assert.equal(isExcludedRuntimeConfig("sub/.opencode/opencode.json"), true, "a tracked nested .opencode config must be excluded from the copy");
  assert.equal(isExcludedRuntimeConfig(".opencode/opencode.json"), true);
  assert.equal(isExcludedRuntimeConfig("sub/regular.json"), false);

  const workspace = mkdtempSync(join(tmpdir(), "tomoe-nested-"));
  try {
    mkdirSync(join(workspace, "sub", ".opencode"), { recursive: true });
    writeFileSync(join(workspace, "sub", ".opencode", "opencode.json"), "{}");
    const violations = findWorkspaceViolations(workspace);
    assert.ok(violations.some((v) => v.includes("sub/.opencode")), "a nested .opencode directory must be a launch violation");
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

process.exit(failures === 0 ? 0 : 1);
