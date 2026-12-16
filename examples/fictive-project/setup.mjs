#!/usr/bin/env node

import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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

console.log(out);
