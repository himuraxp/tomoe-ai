#!/usr/bin/env node

import { createHash } from "node:crypto";
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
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
    "  tomoe review --repo <path> [--prompt <text>] [--profile <name>] [--keep-workspace]   review the uncommitted changes of a project",
    "  tomoe export --repo <path> [--session <id> | --last] [--profile <name>] [--out <name>]   save the recorded review into the project",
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
    "  --last              export the most recent successful review of this project and profile",
    "  --out <name>        file name written into the profile deliverables directory (default: review.md)",
    "  --keep-workspace    keep the workspace copy after the session (diagnostics; purged by default)",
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
    console.error(`review:   node examples/fictive-project/setup.mjs --profile ${profilePath}`);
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

function readJson(path, refuseMessage) {
  if (!existsSync(path)) refuse(refuseMessage);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    refuse(`${path}: invalid JSON`);
  }
}

function sessionSucceeded(sessionDir) {
  return readJsonSoft(join(sessionDir, "output", "result.json"))?.status === "success";
}

function sessionCompletionRefusal(sessionDir) {
  const result = readJson(join(sessionDir, "output", "result.json"), `${sessionDir}: not a completed review (missing output/result.json)`);
  if (result.status !== "success") {
    return `session "${basename(sessionDir)}" did not reach a usable result (see its output/result.json) — only successful reviews are exportable`;
  }
  return null;
}

function readJsonSoft(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function purgeWorkspace(sessionDir) {
  if (hasFlag("--keep-workspace")) {
    console.log(`review: workspace copy kept for diagnostics at ${join(sessionDir, "workspace")} (delete it when done)`);
    return;
  }
  rmSync(join(sessionDir, "workspace"), { recursive: true, force: true });
}

function doReview() {
  const repo = resolveRepo();
  if (!repo) usage();
  const { name, path: profilePath, profile } = resolveProfile();
  const instruction = resolveInstruction();

  const deliverables = resolve(profile.deliverables_dir);
  if (!existsSync(deliverables)) {
    refuse(`the profile deliverables directory does not exist: ${deliverables} — create it before reviewing (the export destination is prepared up front)`);
  }

  const diff = git(repo, ["diff", "HEAD"]);
  if (diff.trim() === "") {
    console.log(`review: ${repo} has no uncommitted tracked changes to review (nothing to send to the provider)`);
    process.exit(0);
  }

  const sessionId = `${new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 17)}-${Math.random().toString(16).slice(2, 8)}`;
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
    deliverables_dir: deliverables,
    authorized_deliverables_dir: realpathSync(deliverables),
    instruction_source: instruction.source,
    built_by: "scripts/review.mjs",
    built_at: new Date().toISOString(),
  }, null, 2) + "\n");

  const session = spawnSync(process.execPath, [join(here, "session.mjs"), "--session", sessionDir, "--mode", "review", "--prompt", instruction.text], { stdio: "inherit" });
  if (session.status !== 0) {
    purgeWorkspace(sessionDir);
    console.error(`review: session failed (exit ${session.status}) — no exportable result was recorded; diagnostics are kept under ${join(sessionDir, "output")}`);
    process.exit(session.status ?? 1);
  }
  if (!sessionSucceeded(sessionDir)) {
    purgeWorkspace(sessionDir);
    console.error(`review: the session did not reach a usable result (see output/result.json)`);
    process.exit(1);
  }

  purgeWorkspace(sessionDir);
  console.log(`review: session ${sessionId} recorded for ${repo}`);
  console.log(`review: export the result with: tomoe export --repo ${repo} --last --profile ${name}`);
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
  if (hasFlag("--last") && flag("--session")) {
    refuse("--last and --session are mutually exclusive (the selector must be unambiguous)");
  }
  const sessionsRoot = sessionsRootOf(repo);
  if (hasFlag("--last")) {
    const wantedProfile = basename(flag("--profile") ?? "default");
    if (!existsSync(sessionsRoot)) refuse(`no recorded review for this project (run: tomoe review --repo ${repo})`);
    const candidates = [];
    for (const entry of readdirSync(sessionsRoot).filter((entry) => statSync(join(sessionsRoot, entry)).isDirectory())) {
      const dir = join(sessionsRoot, entry);
      const meta = readJsonSoft(join(dir, "control", "review-meta.json"));
      if (!meta || meta.profile_name !== wantedProfile) continue;
      if (!sessionSucceeded(dir)) continue;
      const result = readJsonSoft(join(dir, "output", "result.json"));
      candidates.push({ dir, id: entry, epochMs: Number(result?.recorded_at_epoch_ms ?? 0) });
    }
    if (candidates.length === 0) refuse(`no successful review to export for profile "${wantedProfile}"`);
    candidates.sort((a, b) => b.epochMs - a.epochMs || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return candidates[0].dir;
  }
  const sessionId = flag("--session");
  if (!sessionId) usage();
  const dir = findSession(sessionId);
  const refusal = sessionCompletionRefusal(dir);
  if (refusal) refuse(refusal);
  return dir;
}

function doExport() {
  const repo = resolveRepo();
  if (!repo) usage();
  const sessionDir = resolveExportSession(repo);
  const metaPath = join(sessionDir, "control", "review-meta.json");
  const meta = readJson(metaPath, `${sessionDir}: not a recorded review (missing control/review-meta.json)`);
  if (meta.repository !== repo) {
    refuse(`this session belongs to ${meta.repository} — the export destination is confined to the original project`);
  }
  const resultPath = join(sessionDir, "output", "review.md");
  if (!existsSync(resultPath)) refuse(`${sessionDir}: no successful review result to export`);

  const deliverables = meta.deliverables_dir;
  const authorized = meta.authorized_deliverables_dir;
  if (!deliverables || !isAbsolute(deliverables) || !authorized || !isAbsolute(authorized)) {
    refuse(`the recorded review has no usable deliverables directory`);
  }
  if (authorized === repo || !authorized.startsWith(repo + "/")) {
    refuse(`the directory authorized by the review resolves outside the original project: ${authorized}`);
  }
  if (!existsSync(deliverables)) refuse(`the recorded deliverables directory does not exist: ${deliverables}`);
  const realDeliverables = realpathSync(deliverables);
  if (realDeliverables === repo || !realDeliverables.startsWith(repo + "/")) {
    refuse(`the export destination must be a strict subdirectory of the original project: ${realDeliverables}`);
  }
  if (realDeliverables !== authorized) {
    refuse(`the export destination ${realDeliverables} is not the directory authorized by the review (${authorized})`);
  }

  const outName = flag("--out") ?? "review.md";
  if (outName.includes("/") || outName.startsWith(".")) refuse(`--out must be a plain file name (got "${outName}")`);
  const destination = join(realDeliverables, outName);
  try {
    copyFileSync(resultPath, destination, constants.COPYFILE_EXCL);
  } catch (error) {
    if (error?.code === "EEXIST") {
      refuse(`${destination} already exists — an existing deliverable is never overwritten silently (choose another --out name)`);
    }
    throw error;
  }
  console.log(`export: ${destination}`);
  console.log(`export: the draft is a new untracked file — it is never added to the git index, committed or pushed by Tomoe`);
  process.exit(0);
}

if (command === "review") doReview();
else if (command === "export") doExport();
else usage();
