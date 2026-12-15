#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { validateProfileDocument, checkSecretsResolved } from "../scripts/validate-profile.mjs";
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

test("profile-beta validates independently", () => {
  const result = validateProfileDocument(load("profile-beta.json"));
  assert.equal(result.valid, true, result.errors.join("; "));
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
    assert.deepEqual(parsed.plugins, ["-*"]);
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
    assert.deepEqual(effects("subagent"), ["deny"]);
    const editAll = generated.permissions.find((r) => r.action === "edit" && r.resource === "*");
    assert.equal(editAll.effect, "deny");
    const editDeliverables = generated.permissions.find((r) => r.action === "edit" && r.resource.endsWith("/deliverables/*"));
    assert.equal(editDeliverables.effect, "allow");
    assert.deepEqual(generated.mcp, {});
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

process.exit(failures === 0 ? 0 : 1);
