#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const SCHEMA_VERSION = "1.0.0";
const ADAPTERS = ["fictive", "openai-compatible"];

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

class Errors {
  constructor() { this.list = []; }
  add(field, rule) { this.list.push(`${field}: ${rule}`); }
  get count() { return this.list.length; }
}

function rejectUnknownFields(obj, spec, prefix, errors) {
  for (const key of Object.keys(obj)) {
    if (!(key in spec)) errors.add(`${prefix}${key}`, "unknown field");
  }
}

function checkString(obj, field, { required = true, minLength = 1, maxLength = 4096, pattern = null } = {}, errors) {
  const value = obj[field];
  if (value === undefined) {
    if (required) errors.add(field, "required");
    return;
  }
  if (typeof value !== "string") { errors.add(field, "must be a string"); return; }
  if (value.length < minLength) errors.add(field, `must be at least ${minLength} characters`);
  if (value.length > maxLength) errors.add(field, `must be at most ${maxLength} characters`);
  if (pattern && !pattern.test(value)) errors.add(field, "has an invalid format");
}

function checkEnum(obj, field, allowed, errors) {
  const value = obj[field];
  if (value === undefined) { errors.add(field, "required"); return; }
  if (!allowed.includes(value)) errors.add(field, `must be one of ${allowed.join(", ")}`);
}

function validateProfile(profile, errors) {
  if (!isObj(profile)) { errors.add("profile", "must be an object"); return; }

  const topSpec = {
    schema_version: true, name: true, language: true, provider: true, workdir: true,
    deliverables_dir: true, capabilities: true, secrets: true,
  };
  rejectUnknownFields(profile, topSpec, "", errors);

  if (profile.schema_version !== undefined && profile.schema_version !== SCHEMA_VERSION) {
    errors.add("schema_version", `unsupported version, expected ${SCHEMA_VERSION}`);
  } else if (profile.schema_version === undefined) {
    errors.add("schema_version", "required");
  }

  checkString(profile, "name", { maxLength: 64, pattern: /^[a-z0-9][a-z0-9-]*$/ }, errors);
  checkString(profile, "language", { pattern: /^[a-z]{2}$/ }, errors);
  checkString(profile, "workdir", {}, errors);
  checkString(profile, "deliverables_dir", {}, errors);
  if (typeof profile.workdir === "string" && !isAbsoluteSafe(profile.workdir)) errors.add("workdir", "must be an absolute path");
  if (typeof profile.deliverables_dir === "string" && !isAbsoluteSafe(profile.deliverables_dir)) errors.add("deliverables_dir", "must be an absolute path");

  if (isAbsolute(profile.workdir ?? "") && isAbsolute(profile.deliverables_dir ?? "")) {
    const workdir = resolve(profile.workdir);
    const deliverables = resolve(profile.deliverables_dir);
    if (!deliverables.startsWith(workdir + "/")) {
      errors.add("deliverables_dir", "must be a strict subdirectory of workdir");
    }
  }

  if (isObj(profile.provider)) {
    rejectUnknownFields(profile.provider, { adapter: true, model: true, base_url: true, launch: true }, "provider.", errors);
    checkEnum(profile.provider, "adapter", ADAPTERS, errors);
    checkString(profile.provider, "model", { maxLength: 128 }, errors);
    checkString(profile.provider, "base_url", { pattern: /^https:\/\// }, errors);
    if (isObj(profile.provider.launch)) {
      rejectUnknownFields(profile.provider.launch, { provider_id: true, model_id: true, runtime: true }, "provider.launch.", errors);
      checkString(profile.provider.launch, "provider_id", { maxLength: 64, pattern: /^[a-z0-9][a-z0-9-]*$/ }, errors);
      checkString(profile.provider.launch, "model_id", { maxLength: 128 }, errors);
      if (isObj(profile.provider.launch.runtime)) {
        const runtime = profile.provider.launch.runtime;
        rejectUnknownFields(runtime, { npm: true, base_url_env: true, api_key_env: true }, "provider.launch.runtime.", errors);
        checkString(runtime, "npm", { maxLength: 128 }, errors);
        checkString(runtime, "base_url_env", { maxLength: 64, pattern: /^[A-Z][A-Z0-9_]*$/ }, errors);
        checkString(runtime, "api_key_env", { maxLength: 64, pattern: /^[A-Z][A-Z0-9_]*$/ }, errors);
      } else if (profile.provider.adapter !== "fictive") {
        errors.add("provider.launch.runtime", "is required: the engine silently ignores an undeclared provider, so the runtime driver and its environment references must be pinned");
      }
    } else if (profile.provider.launch !== undefined) {
      errors.add("provider.launch", "must be an object");
    } else if (profile.provider.adapter === "openai-compatible") {
      errors.add("provider.launch", "is required for the openai-compatible adapter (pins the session model: provider_id/model_id/runtime)");
    }
  } else if (profile.provider !== undefined) {
    errors.add("provider", "must be an object");
  } else {
    errors.add("provider", "required");
  }

  if (isObj(profile.capabilities)) {
    const capSpec = {
      filesystem_read: true, filesystem_write: true, shell: true,
      network: true, mcp: true, plugins: true, share: true,
    };
    rejectUnknownFields(profile.capabilities, capSpec, "capabilities.", errors);
    checkEnum(profile.capabilities, "filesystem_read", ["project"], errors);
    checkEnum(profile.capabilities, "filesystem_write", ["explicit"], errors);
    checkEnum(profile.capabilities, "shell", ["deny"], errors);
    checkEnum(profile.capabilities, "network", ["provider-only"], errors);
    checkEnum(profile.capabilities, "mcp", ["off"], errors);
    checkEnum(profile.capabilities, "plugins", ["off"], errors);
    checkEnum(profile.capabilities, "share", ["off"], errors);
  } else if (profile.capabilities !== undefined) {
    errors.add("capabilities", "must be an object");
  } else {
    errors.add("capabilities", "required");
  }

  if (isObj(profile.secrets)) {
    if (Object.keys(profile.secrets).length === 0 && profile.provider?.adapter !== "fictive") {
      errors.add("secrets", "must define at least one secret reference");
    }
    for (const [key, secret] of Object.entries(profile.secrets)) {
      if (!/^[a-z][a-z0-9_]*$/.test(key)) { errors.add(`secrets.${key}`, "invalid secret key"); continue; }
      if (!isObj(secret)) { errors.add(`secrets.${key}`, "must be an object"); continue; }
      rejectUnknownFields(secret, { source: true, ref: true }, `secrets.${key}.`, errors);
      checkEnum(secret, "source", ["env", "keyring"], errors);
      checkString(secret, "ref", { maxLength: 128, pattern: /^[A-Z][A-Z0-9_]*$/ }, errors);
    }
  } else if (profile.secrets !== undefined) {
    errors.add("secrets", "must be an object");
  } else {
    errors.add("secrets", "required");
  }
}

function isAbsoluteSafe(value) {
  return typeof value === "string" && isAbsolute(value) && !value.includes("\0");
}

export function validateProfileDocument(profile) {
  const errors = new Errors();
  validateProfile(profile, errors);
  return { valid: errors.count === 0, errors: errors.list };
}

export function checkSecretsResolved(profile, env = process.env) {
  const missing = [];
  if (isObj(profile.secrets)) {
    for (const [key, secret] of Object.entries(profile.secrets)) {
      if (isObj(secret) && secret.source === "env" && !(secret.ref in env)) {
        missing.push({ key, ref: secret.ref });
      }
    }
  }
  return missing;
}

export function assertNoSecretValue(profile, text, env = process.env, extraRefs = []) {
  const values = [];
  if (!isObj(profile.secrets)) return values;
  const refs = new Set(extraRefs);
  for (const secret of Object.values(profile.secrets)) {
    if (!isObj(secret)) continue;
    if (typeof secret.value === "string") values.push(secret.value);
    if (secret.source === "env" && typeof secret.ref === "string") refs.add(secret.ref);
  }
  for (const ref of refs) {
    const resolved = env[ref];
    if (typeof resolved === "string" && resolved.length >= 8) values.push(resolved);
  }
  for (const value of values) {
    if (value && text.includes(value)) {
      throw new Error("a resolved secret value leaked into generated output");
    }
  }
  return values;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMain) {
  const profilePath = process.argv[2];
  const checkSecrets = process.argv.includes("--check-secrets");

  if (!profilePath) {
    console.error("usage: validate-profile.mjs <profile.json> [--check-secrets]");
    process.exit(2);
  }

  let profile;
  try {
    profile = JSON.parse(readFileSync(profilePath, "utf8"));
  } catch (error) {
    console.error(`invalid JSON in ${profilePath}`);
    process.exit(2);
  }

  const result = validateProfileDocument(profile);
  for (const message of result.errors) console.error(`${profilePath}: ${message}`);

  if (result.valid && checkSecrets) {
    for (const missing of checkSecretsResolved(profile)) {
      console.error(`${profilePath}: secret for ${missing.key} is not resolved (missing environment variable ${missing.ref})`);
      result.valid = false;
    }
  }

  process.exit(result.valid ? 0 : 1);
}
