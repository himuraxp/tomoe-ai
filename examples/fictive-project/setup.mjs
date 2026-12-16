#!/usr/bin/env node

import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function git(args, repo) {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  if (result.status !== 0) {
    console.error(`setup: git ${args[0]} failed: ${(result.stderr ?? "").trim()}`);
    process.exit(1);
  }
  return (result.stdout ?? "").toString();
}

const outIndex = process.argv.indexOf("--out");
let out;
if (outIndex > -1) {
  out = resolve(process.argv[outIndex + 1]);
  if (existsSync(out)) {
    console.error(`setup: ${out} already exists — choose a new directory (the generated project must be fresh)`);
    process.exit(1);
  }
} else {
  out = mkdtempSync(join(tmpdir(), "fictive-project-"));
}

const profileIndex = process.argv.indexOf("--profile");
if (profileIndex > -1 && process.argv[profileIndex + 1] === undefined) {
  console.error("usage: setup.mjs [--out <dir>] [--profile <profile.json>]");
  process.exit(2);
}
const profileTarget = profileIndex > -1 ? resolve(process.argv[profileIndex + 1]) : null;

try {
  cpSync(join(here, "baseline"), out, { recursive: true });
} catch (error) {
  console.error(`setup: ${error.message}`);
  process.exit(1);
}

git(["init", "-q"], out);
git(["add", "-A"], out);
git(["-c", "user.email=fictive@example.invalid", "-c", "user.name=fictive", "commit", "-q", "-m", "baseline: generic task manager"], out);
git(["apply", join(here, "changes.patch")], out);

const status = git(["status", "--porcelain"], out).trim();
if (status === "") {
  console.error("setup: the generated project has no uncommitted changes — the fixtures are inconsistent");
  rmSync(out, { recursive: true, force: true });
  process.exit(1);
}

const project = realpathSync(out);
mkdirSync(join(project, "deliverables"), { recursive: true });

if (profileTarget) {
  mkdirSync(dirname(profileTarget), { recursive: true });
  const profile = {
    schema_version: "1.0.0",
    name: basename(profileTarget, ".json"),
    language: "en",
    provider: {
      adapter: "fictive",
      model: "fictive-model-1",
      base_url: "https://fictive.example/api",
      launch: { provider_id: "fictive", model_id: "fictive-model-1" },
    },
    workdir: project,
    deliverables_dir: join(project, "deliverables"),
    capabilities: { filesystem_read: "project", filesystem_write: "explicit", shell: "deny", network: "provider-only", mcp: "off", plugins: "off", share: "off" },
    secrets: {},
  };
  try {
    writeFileSync(profileTarget, JSON.stringify(profile, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error?.code === "EEXIST") {
      console.error(`setup: ${profileTarget} already exists — an existing profile is never overwritten (choose another --profile path)`);
      process.exit(1);
    }
    throw error;
  }
  console.log(`profile: ${profileTarget}`);
}

console.log(project);
