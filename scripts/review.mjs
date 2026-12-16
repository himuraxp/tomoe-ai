#!/usr/bin/env node

import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { validateProfileDocument } from "./validate-profile.mjs";

const NODE_MIN_MAJOR = 20;
if (Number(process.versions.node.split(".")[0]) < NODE_MIN_MAJOR) {
  console.error(`review: Node.js >= ${NODE_MIN_MAJOR} required (found ${process.versions.node})`);
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const home = resolve(process.env.TOMOE_HOME ?? join(homedir(), ".tomoe"));

const args = process.argv.slice(2);
const command = args[0];

function flag(name) {
  const i = args.indexOf(name);
  return i > -1 ? args[i + 1] : null;
}

function hasFlag(name) {
  return args.includes(name);
}

function refuse(message) {
  console.error(`review: ${message}`);
  process.exit(2);
}

function git(repo, gitArgs) {
  const result = spawnSync("git", ["-C", repo, ...gitArgs], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) {
    refuse(`git ${gitArgs[0]} failed in ${repo}: ${(result.stderr ?? "").trim()}`);
  }
  return (result.stdout ?? "").toString();
}

function usage() {
  process.stderr.write([
    "usage:",
    "  tomoe review --repo <path> [--prompt <text>] [--profile <name>]    review the uncommitted changes of a project",
    "  tomoe export --repo <path> [--session <id> | --last] [--out <name>] save the reviewed result into the project",
    "",
    "examples:",
    "  tomoe review --repo ./my-project",
    '  tomoe review --repo ./my-project --prompt "Analyze regression risks"',
    "  tomoe export --repo ./my-project --last",
    "",
    "options:",
    "  --profile <name>    profile stored in <home>/profiles/<name>.json (default: default)",
    "  --prompt <text>     instruction for the review (default: the generic review instruction)",
    "  --session <id>      export a specific recorded review of this project",
    "  --last              export the most recent successful review of this project",
    "  --out <name>        file name written into the profile deliverables directory (default: review.md)",
  ].join("\n") + "\n");
  process.exit(2);
}

function resolveRepo() {
  const repoArg = flag("--repo");
  if (!repoArg) return null;
  if (!existsSync(repoArg)) refuse(`${repoArg}: no such directory`);
  const repo = realpathSync(resolve(repoArg));
  if (!existsSync(join(repo, ".git"))) refuse(`${repo}: not a git repository`);
  return repo;
}

function projectKeyOf(repo) {
  const digest = createHash("sha256").update(repo).digest("hex").slice(0, 12);
  return `${basename(repo)}-${digest}`;
}

function resolveProfile() {
  const name = flag("--profile") ?? "default";
  const profilePath = join(home, "profiles", `${basename(name)}.json`);
  if (!existsSync(profilePath)) {
    console.error(`review: no profile "${name}" at ${profilePath}`);
    console.error(`review: create one, for example:`);
    console.error(`review:   mkdir -p ${join(home, "profiles")}`);
    console.error(`review:   cp examples/profiles/profile-alpha.json ${profilePath}`);
    console.error(`review:   edit provider (adapter, model, launch) and workdir, then run: validate-profile.mjs ${profilePath} --check-secrets`);
    process.exit(2);
  }
  let profile;
  try {
    profile = JSON.parse(readFileSync(profilePath, "utf8"));
  } catch {
    refuse(`${profilePath}: invalid JSON`);
  }
  const result = validateProfileDocument(profile);
  for (const message of result.errors) console.error(`${profilePath}: ${message}`);
  if (!result.valid) process.exit(2);
  return { name, path: profilePath, profile };
}

function sessionsRootOf(repo) {
  return join(home, "state", "projects", projectKeyOf(repo), "sessions");
}

function resolveInstruction() {
  const custom = flag("--prompt");
  if (custom) return { text: custom, source: "custom" };
  const instructionPath = join(here, "review-instruction.md");
  if (!existsSync(instructionPath)) refuse(`${instructionPath}: the generic review instruction is missing from the distribution`);
  return { text: readFileSync(instructionPath, "utf8").trim(), source: "generic" };
}

function doReview() {
  const repo = resolveRepo();
  if (!repo) usage();
  const { name, path: profilePath, profile } = resolveProfile();
  const instruction = resolveInstruction();

  const diff = git(repo, ["diff", "HEAD"]);
  if (diff.trim() === "") {
    console.log(`review: ${repo} has no uncommitted tracked changes to review (nothing to send to the provider)`);
    process.exit(0);
  }

  const sessionId = `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}-${Math.random().toString(16).slice(2, 10)}`;
  const sessionDir = join(sessionsRootOf(repo), sessionId);
  if (existsSync(sessionDir)) refuse(`${sessionDir}: session id collision (retry)`);

  const prepare = spawnSync(process.execPath, [join(here, "prepare-workspace.mjs"), "--profile", profilePath, "--repo", repo, "--out", sessionDir], { stdio: "inherit" });
  if (prepare.status !== 0) process.exit(prepare.status ?? 1);

  writeFileSync(join(sessionDir, "control", "review-meta.json"), JSON.stringify({
    session_id: sessionId,
    project_key: projectKeyOf(repo),
    repository: repo,
    profile_name: name,
    profile_path: profilePath,
    deliverables_dir: profile.deliverables_dir,
    instruction_source: instruction.source,
    built_by: "scripts/review.mjs",
    built_at: new Date().toISOString(),
  }, null, 2) + "\n");

  const session = spawnSync(process.execPath, [join(here, "session.mjs"), "--session", sessionDir, "--mode", "review", "--prompt", instruction.text], { stdio: "inherit" });
  if (session.status !== 0) {
    console.error(`review: session failed (exit ${session.status}) — no result is recorded as successful; the workspace copy is kept under ${join(sessionDir, "workspace")} for diagnosis`);
    process.exit(session.status ?? 1);
  }

  const recorded = join(sessionDir, "output", "review.md");
  if (!existsSync(recorded)) refuse(`the session did not record a review result (${recorded})`);

  rmSync(join(sessionDir, "workspace"), { recursive: true, force: true });
  console.log(`review: session ${sessionId} recorded for ${repo}`);
  console.log(`review: export the result with: tomoe export --repo ${repo} --last`);
  process.exit(0);
}

function findSession(sessionId) {
  if (!/^[A-Za-z0-9._-]+$/.test(sessionId)) {
    refuse(`"${sessionId}" is not a valid session id`);
  }
  const dir = join(sessionsRootOf(resolveRepo()), sessionId);
  if (!existsSync(dir)) {
    refuse(`no session "${sessionId}" for this project (sessions are recorded per project identity; another project never exposes its sessions)`);
  }
  return dir;
}

function resolveExportSession(repo) {
  const sessionsRoot = join(home, "state", "projects", projectKeyOf(repo), "sessions");
  if (hasFlag("--last")) {
    if (!existsSync(sessionsRoot)) refuse(`no recorded review for this project (run: tomoe review --repo ${repo})`);
    const entries = readdirSync(sessionsRoot).filter((entry) => statSync(join(sessionsRoot, entry)).isDirectory()).sort().reverse();
    for (const entry of entries) {
      if (existsSync(join(sessionsRoot, entry, "output", "review.md"))) return join(sessionsRoot, entry);
    }
    refuse(`no successful review to export for this project`);
  }
  const sessionId = flag("--session");
  if (!sessionId) usage();
  return findSession(sessionId);
}

function doExport() {
  const repo = resolveRepo();
  if (!repo) usage();
  const sessionDir = resolveExportSession(repo);
  const metaPath = join(sessionDir, "control", "review-meta.json");
  if (!existsSync(metaPath)) refuse(`${sessionDir}: not a recorded review (missing control/review-meta.json)`);
  let meta;
  try {
    meta = JSON.parse(readFileSync(metaPath, "utf8"));
  } catch {
    refuse(`${metaPath}: invalid review metadata`);
  }
  if (meta.repository !== repo) {
    refuse(`this session belongs to ${meta.repository} — the export destination is confined to the original project`);
  }
  const resultPath = join(sessionDir, "output", "review.md");
  if (!existsSync(resultPath)) refuse(`${sessionDir}: no successful review result to export`);

  const deliverables = meta.deliverables_dir;
  if (!deliverables || !isAbsolute(deliverables)) refuse(`the recorded profile has no usable deliverables directory`);
  if (!existsSync(deliverables)) refuse(`the profile deliverables directory does not exist: ${deliverables}`);
  const realDeliverables = realpathSync(deliverables);
  if (realDeliverables !== repo && !realDeliverables.startsWith(repo + "/")) {
    refuse(`the profile deliverables directory resolves outside the original project: ${realDeliverables}`);
  }

  const outName = flag("--out") ?? "review.md";
  if (outName.includes("/") || outName.startsWith(".")) refuse(`--out must be a plain file name (got "${outName}")`);
  const destination = join(realDeliverables, outName);
  if (existsSync(destination)) {
    refuse(`${destination} already exists — an existing deliverable is never overwritten silently (choose another --out name)`);
  }

  cpSync(resultPath, destination);
  console.log(`export: ${destination}`);
  console.log(`export: the draft is a new untracked file — it is never added to the git index, committed or pushed by Tomoe`);
  process.exit(0);
}

if (command === "review") doReview();
else if (command === "export") doExport();
else usage();
