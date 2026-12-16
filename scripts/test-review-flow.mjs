#!/usr/bin/env node

import assert from "node:assert";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INSTALL = join(ROOT, "scripts/install.mjs");
const LAUNCHER = join(ROOT, "bin/tomoe");
const SETUP = join(ROOT, "examples/fictive-project/setup.mjs");

const engineWhich = spawnSync("which", ["opencode"], { encoding: "utf8" });
const ENGINE = engineWhich.status === 0 ? engineWhich.stdout.trim() : null;
if (!ENGINE) {
  console.error("test-review-flow: the opencode binary is required (which opencode failed)");
  process.exit(2);
}

let failures = 0;
const test = (name, fn) => {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}: ${error.message}`);
    failures += 1;
  }
};

const env = {
  ...process.env,
  TOMOE_OPENCODE: ENGINE,
  TOMOE_FICTIVE_BASE_URL: "https://fictive.example/api",
  TOMOE_FICTIVE_API_KEY: "test-only-fake-key",
};

const commitIn = (repo, message) => {
  const run = (gitArgs) =>
    spawnSync("git", ["-C", repo, "-c", "user.email=tomoe@example.invalid", "-c", "user.name=tomoe", ...gitArgs], { encoding: "utf8" });
  assert.equal(run(["add", "-A"]).status, 0, "git add failed");
  const pending = run(["status", "--porcelain"]);
  assert.equal(pending.status, 0, "git status failed");
  if (pending.stdout.trim() === "") return;
  const commit = run(["commit", "-m", message]);
  assert.equal(commit.status, 0, `git commit failed: ${commit.stderr}`);
};

const fresh = (label) => mkdtempSync(join(tmpdir(), `tomoe-review-${label}-`));
const cleanup = (dir) => rmSync(dir, { recursive: true, force: true });
const readdirSyncSafe = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

const runTomoe = (home, args) =>
  spawnSync(process.execPath, [LAUNCHER, ...args], { encoding: "utf8", env: { ...env, TOMOE_HOME: home } });

const runReviewScript = (scriptRoot, home, args) =>
  spawnSync(process.execPath, [join(scriptRoot, "scripts", "review.mjs"), ...args], { encoding: "utf8", env: { ...env, TOMOE_HOME: home } });

const sessionsRoot = (home, repo) => {
  const canonical = realpathSync(repo);
  const key = `${resolve(canonical).split("/").pop()}-${createHash("sha256").update(canonical).digest("hex").slice(0, 12)}`;
  return join(home, "state", "projects", key, "sessions");
};

const sessionsOf = (home, repo) => {
  const root = sessionsRoot(home, repo);
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((entry) => !entry.startsWith(".")).sort();
};

const fakeProject = (label) => {
  const parent = fresh(`proj-${label}`);
  const project = join(parent, "demo");
  const setup = spawnSync(process.execPath, [SETUP, "--out", project], { encoding: "utf8", cwd: ROOT });
  assert.equal(setup.status, 0, `setup.mjs failed: ${setup.stderr}`);
  return { parent, project: realpathSync(project) };
};

const writeProfile = (home, name, project, deliverables = join(project, "deliverables")) => {
  mkdirSync(join(home, "profiles"), { recursive: true });
  const profile = {
    schema_version: "1.0.0",
    name,
    language: "en",
    provider: {
      adapter: "fictive",
      model: "fictive-model-1",
      base_url: "https://fictive.example/api",
      launch: {
        provider_id: "fictive",
        model_id: "fictive-model-1",
        runtime: { npm: "@ai-sdk/openai-compatible", base_url_env: "TOMOE_FICTIVE_BASE_URL", api_key_env: "TOMOE_FICTIVE_API_KEY" },
      },
    },
    workdir: project,
    deliverables_dir: deliverables,
    capabilities: { filesystem_read: "project", filesystem_write: "explicit", shell: "deny", network: "provider-only", mcp: "off", plugins: "off", share: "off" },
    secrets: { api_key: { source: "env", ref: "TOMOE_FICTIVE_API_KEY" } },
  };
  const path = join(home, "profiles", `${name}.json`);
  writeFileSync(path, JSON.stringify(profile, null, 2) + "\n");
  return path;
};

const review = (home, project, profileName, extra = []) =>
  runTomoe(home, ["review", "--repo", project, "--profile", profileName, ...extra]);

const resultOf = (home, project, sessionId) =>
  JSON.parse(readFileSync(join(sessionsRoot(home, project), sessionId, "output", "result.json"), "utf8"));

const metaOf = (home, project, sessionId) =>
  JSON.parse(readFileSync(join(sessionsRoot(home, project), sessionId, "control", "review-meta.json"), "utf8"));

const lastSession = (home, project) => sessionsOf(home, project).at(-1);

const installedOnce = fresh("home");
const sourceCopy = (() => {
  const dest = fresh("src");
  const copy = join(dest, "clone");
  cpSync(ROOT, copy, { recursive: true });
  commitIn(copy, "chore: distribution snapshot for review-flow tests");
  return copy;
})();

const installResult = spawnSync(process.execPath, [INSTALL, "--source", sourceCopy, "--home", installedOnce], { encoding: "utf8", env });
assert.equal(installResult.status, 0, `installer failed: ${installResult.stderr}`);

const patchEngine = (repoRoot, body) => {
  writeFileSync(join(repoRoot, "adapters", "fictive", "engine.mjs"), body);
};

test("R01 a review on the fictive project records a successful session with a clean report and no leftover workspace", () => {
  const { parent, project } = fakeProject("r01");
  const home = fresh("r01-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    const result = review(home, project, "p1");
    assert.equal(result.status, 0, `review failed: ${result.stderr}`);
    const sessions = sessionsOf(home, project);
    assert.equal(sessions.length, 1, `expected one session, got ${sessions.length}`);
    const sessionDir = join(sessionsRoot(home, project), sessions[0]);
    assert.ok(existsSync(join(sessionDir, "output", "review.md")), "output/review.md must exist");
    assert.equal(resultOf(home, project, sessions[0]).status, "success", "the session must record an explicit success status");
    assert.ok(!existsSync(join(sessionDir, "workspace")), "the workspace copy must be purged after a successful review");
    assert.match(result.stdout, new RegExp(sessions[0]), "the session id must be printed");
    const meta = metaOf(home, project, sessions[0]);
    assert.equal(meta.repository, project);
    assert.equal(meta.instruction_source, "generic");
    assert.ok(existsSync(meta.authorized_deliverables_dir), "the authorized deliverables directory must be recorded");
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R02 the generic instruction is the default and --prompt overrides it", () => {
  const { parent, project } = fakeProject("r02");
  const home = fresh("r02-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    assert.equal(review(home, project, "p1", ["--prompt", "Analyze regression risks"]).status, 0);
    const sessions = sessionsOf(home, project);
    assert.equal(sessions.length, 2);
    const sources = sessions.map((id) => metaOf(home, project, id).instruction_source);
    assert.deepEqual(sources, ["generic", "custom"]);
    assert.equal(metaOf(home, project, sessions[1]).profile_name, "p1");
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R03 a clean repository is refused gracefully with no session created and nothing sent", () => {
  const { parent, project } = fakeProject("r03");
  const home = fresh("r03-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    commitIn(project, "apply the fictive changes to make the repo clean");
    const result = review(home, project, "p1");
    assert.equal(result.status, 0, `a clean repo must not be an error: ${result.stderr}`);
    assert.match(result.stdout, /no uncommitted tracked changes/);
    assert.equal(sessionsOf(home, project).length, 0, "no session must be recorded");
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R04 the project identity comes from the canonical path (symlinks collapse to one project)", () => {
  const { parent, project } = fakeProject("r04");
  const home = fresh("r04-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    const link = join(parent, "demo-link");
    symlinkSync(project, link, "dir");
    assert.equal(review(home, link, "p1").status, 0, "review through the symlink must succeed");
    const sessions = sessionsOf(home, link);
    assert.equal(sessions.length, 1);
    const meta = metaOf(home, link, sessions[0]);
    assert.equal(meta.repository, project, "the recorded repository must be the canonical path");
    assert.deepEqual(sessionsOf(home, project), sessions, "both spellings must share one session store");
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R05 sessions of another project are neither visible nor exportable", () => {
  const a = fakeProject("r05a");
  const b = fakeProject("r05b");
  const home = fresh("r05-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "pa", a.project);
    writeProfile(home, "pb", b.project);
    assert.equal(review(home, a.project, "pa").status, 0);
    const idA = lastSession(home, a.project);
    const result = runTomoe(home, ["export", "--repo", b.project, "--session", idA, "--profile", "pb"]);
    assert.notEqual(result.status, 0, "exporting another project's session must be refused");
    assert.match(result.stderr, /never exposes its sessions/);
    assert.equal(sessionsOf(home, b.project).length, 0);
  } finally {
    cleanup(a.parent);
    cleanup(b.parent);
    cleanup(home);
  }
});

test("R06 export --last writes the recorded report as an untracked deliverable", () => {
  const { parent, project } = fakeProject("r06");
  const home = fresh("r06-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    const id = lastSession(home, project);
    const before = spawnSync("git", ["-C", project, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout;
    const result = runTomoe(home, ["export", "--repo", project, "--last", "--profile", "p1"]);
    assert.equal(result.status, 0, `export failed: ${result.stderr}`);
    const deliverable = join(project, "deliverables", "review.md");
    assert.ok(existsSync(deliverable), "the deliverable must exist in the project");
    assert.equal(readFileSync(deliverable).toString(), readFileSync(join(sessionsRoot(home, project), id, "output", "review.md")).toString());
    const status = spawnSync("git", ["-C", project, "status", "--porcelain"], { encoding: "utf8" }).stdout;
    assert.match(status, /^\?\? deliverables\//m, "the deliverable must be untracked");
    const staged = spawnSync("git", ["-C", project, "diff", "--cached", "--name-only"], { encoding: "utf8" }).stdout;
    assert.equal(staged.trim(), "", "nothing must ever be staged");
    const after = spawnSync("git", ["-C", project, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout;
    assert.equal(after, before, "HEAD must never move");
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R07 the export replays the recorded result (no new engine round)", () => {
  const { parent, project } = fakeProject("r07");
  const home = fresh("r07-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    const id = lastSession(home, project);
    const recorded = readFileSync(join(sessionsRoot(home, project), id, "output", "review.md"));
    assert.equal(runTomoe(home, ["export", "--repo", project, "--last", "--out", "a.md", "--profile", "p1"]).status, 0);
    assert.equal(runTomoe(home, ["export", "--repo", project, "--last", "--out", "b.md", "--profile", "p1"]).status, 0);
    assert.equal(readFileSync(join(project, "deliverables", "a.md")).toString(), recorded.toString());
    assert.equal(readFileSync(join(project, "deliverables", "b.md")).toString(), recorded.toString());
    assert.equal(sessionsOf(home, project).length, 1, "exporting must not create new sessions");
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R08 the export destination is confined to the directory authorized by the review", () => {
  const { parent, project } = fakeProject("r08");
  const home = fresh("r08-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    const id = lastSession(home, project);
    const metaPath = join(sessionsRoot(home, project), id, "control", "review-meta.json");
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    const outside = fresh("r08-outside");
    mkdirSync(join(outside, "deliverables"), { recursive: true });
    writeFileSync(metaPath, JSON.stringify({ ...meta, deliverables_dir: join(outside, "deliverables") }, null, 2));
    const result = runTomoe(home, ["export", "--repo", project, "--session", id, "--profile", "p1"]);
    assert.notEqual(result.status, 0, "an export destination outside the project must be refused");
    assert.match(result.stderr, /strict subdirectory/);
    assert.equal(readdirSyncSafe(join(outside, "deliverables")).length, 0, "nothing may be written outside");
    cleanup(outside);
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R09 --out is a plain file name and an existing deliverable is never overwritten", () => {
  const { parent, project } = fakeProject("r09");
  const home = fresh("r09-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    const slash = runTomoe(home, ["export", "--repo", project, "--last", "--out", "sub/x.md", "--profile", "p1"]);
    assert.notEqual(slash.status, 0, "a path in --out must be refused");
    assert.match(slash.stderr, /plain file name/);
    const dot = runTomoe(home, ["export", "--repo", project, "--last", "--out", ".hidden", "--profile", "p1"]);
    assert.notEqual(dot.status, 0, "a dotfile --out must be refused");
    assert.equal(runTomoe(home, ["export", "--repo", project, "--last", "--profile", "p1"]).status, 0);
    const again = runTomoe(home, ["export", "--repo", project, "--last", "--profile", "p1"]);
    assert.notEqual(again.status, 0, "overwriting an existing deliverable must be refused");
    assert.match(again.stderr, /never overwritten/);
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R10 export requires a usable session reference and refuses unknown ids", () => {
  const { parent, project } = fakeProject("r10");
  const home = fresh("r10-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    const none = runTomoe(home, ["export", "--repo", project, "--profile", "p1"]);
    assert.notEqual(none.status, 0, "export without --session/--last must be refused");
    assert.equal(review(home, project, "p1").status, 0);
    const unknown = runTomoe(home, ["export", "--repo", project, "--session", "nope", "--profile", "p1"]);
    assert.notEqual(unknown.status, 0, "an unknown session id must be refused");
    const slash = runTomoe(home, ["export", "--repo", project, "--session", "../escape", "--profile", "p1"]);
    assert.notEqual(slash.status, 0, "a session id with separators must be refused");
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R11 the fictive engine is deterministic for the same diff and pins the model", () => {
  const { parent, project } = fakeProject("r11");
  const home = fresh("r11-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    assert.equal(review(home, project, "p1").status, 0);
    const sessions = sessionsOf(home, project);
    assert.equal(sessions.length, 2);
    const first = readFileSync(join(sessionsRoot(home, project), sessions[0], "output", "review.md")).toString();
    const second = readFileSync(join(sessionsRoot(home, project), sessions[1], "output", "review.md")).toString();
    assert.equal(first, second, "two reviews of the same diff must produce identical output");
    for (const id of sessions) {
      const result = resultOf(home, project, id);
      assert.equal(result.model_reported, "fictive-model-1", "the pinned model must be verified");
      assert.equal(result.status, "success");
    }
    assert.match(first, /tasklist\.mjs/, "the changed file must be reported");
    assert.doesNotMatch(first, /^> build · /m, "the technical header must not leak into the report");
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R12 the repo argument is validated before anything runs", () => {
  const home = fresh("r12-home");
  const missing = fresh("r12-missing");
  const noGit = fresh("r12-nogit");
  try {
    cpSync(installedOnce, home, { recursive: true });
    const noDir = review(home, join(missing, "nowhere"), "p1");
    assert.notEqual(noDir.status, 0);
    assert.match(noDir.stderr, /no such directory/);
    const plain = join(noGit, "plain");
    mkdirSync(plain, { recursive: true });
    const result = review(home, plain, "p1");
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not a git repository/);
  } finally {
    cleanup(missing);
    cleanup(noGit);
    cleanup(home);
  }
});

test("R13 a missing or invalid profile is refused with actionable guidance", () => {
  const { parent, project } = fakeProject("r13");
  const home = fresh("r13-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    const missing = review(home, project, "p1");
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /profiles\/p1\.json/);
    assert.match(missing.stderr, /setup\.mjs --profile/);
    mkdirSync(join(home, "profiles"), { recursive: true });
    writeFileSync(join(home, "profiles", "p1.json"), "{ not json");
    const invalid = review(home, project, "p1");
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /invalid JSON/);
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R14 the recorded metadata is complete enough to export without the original profile", () => {
  const { parent, project } = fakeProject("r14");
  const home = fresh("r14-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    const id = lastSession(home, project);
    const meta = metaOf(home, project, id);
    for (const field of ["session_id", "project_key", "repository", "profile_path", "deliverables_dir", "authorized_deliverables_dir", "instruction_source", "built_at"]) {
      assert.ok(meta[field], `review-meta must carry ${field}`);
    }
    assert.equal(meta.session_id, id);
    rmSync(join(home, "profiles", "p1.json"));
    const result = runTomoe(home, ["export", "--repo", project, "--session", id]);
    assert.equal(result.status, 0, `export must not need the profile file: ${result.stderr}`);
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R15 the installed distribution ships the review flow and passes --check", () => {
  const home = fresh("r15-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    const manifest = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    const release = join(home, "releases", manifest.active_release);
    for (const path of ["scripts/review.mjs", "scripts/review-instruction.md", "adapters/fictive/engine.mjs"]) {
      assert.ok(existsSync(join(release, path)), `${path} must be managed by the release`);
    }
    assert.equal(runTomoe(home, ["--check"]).status, 0);
    const help = runTomoe(home, ["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /tomoe review/);
    assert.match(help.stdout, /tomoe export/);
  } finally {
    cleanup(home);
  }
});

test("R16 a provider failing after a valid header leaves nothing exportable", () => {
  const dest = fresh("r16-src");
  const repoRoot = join(dest, "clone");
  const home = fresh("r16-home");
  try {
    cpSync(ROOT, repoRoot, { recursive: true });
    patchEngine(repoRoot, `process.stdout.write("> build · fictive-model-1\\n");\nprocess.exit(1);\n`);
    const { project } = fakeProject("r16");
    writeProfile(home, "p1", project);
    const result = runReviewScript(repoRoot, home, ["review", "--repo", project, "--profile", "p1"]);
    assert.notEqual(result.status, 0, "a failed engine run must not succeed");
    const id = lastSession(home, project);
    assert.ok(id, "the failed session must still be recorded for diagnostics");
    assert.equal(resultOf(home, project, id).status, "failed", "the explicit status must be failed");
    assert.ok(!existsSync(join(sessionsRoot(home, project), id, "output", "review.md")), "no review result must be recorded");
    const last = runReviewScript(repoRoot, home, ["export", "--repo", project, "--last", "--profile", "p1"]);
    assert.notEqual(last.status, 0, "a failed session must not be exportable");
    assert.match(last.stderr, /no successful review/);
    cleanup(project.split("/").slice(0, -1).join("/"));
  } finally {
    cleanup(dest);
    cleanup(home);
  }
});

test("R17 an empty or purely technical report is refused as success", () => {
  const dest = fresh("r17-src");
  const repoRoot = join(dest, "clone");
  const home = fresh("r17-home");
  try {
    cpSync(ROOT, repoRoot, { recursive: true });
    patchEngine(repoRoot, `process.stdout.write("> build · fictive-model-1\\n");\n`);
    const { project } = fakeProject("r17");
    writeProfile(home, "p1", project);
    const result = runReviewScript(repoRoot, home, ["review", "--repo", project, "--profile", "p1"]);
    assert.notEqual(result.status, 0, "an empty report must not succeed");
    const id = lastSession(home, project);
    assert.equal(resultOf(home, project, id).status, "failed");
    assert.equal(resultOf(home, project, id).report_empty, true);
    cleanup(project.split("/").slice(0, -1).join("/"));
  } finally {
    cleanup(dest);
    cleanup(home);
  }
});

test("R18 diagnostics stay out of the report and out of the exported draft", () => {
  const dest = fresh("r18-src");
  const repoRoot = join(dest, "clone");
  const home = fresh("r18-home");
  try {
    cpSync(ROOT, repoRoot, { recursive: true });
    patchEngine(repoRoot, [
      `process.stdout.write("> build · fictive-model-1\\n");`,
      `process.stdout.write("## Revue\\n\\nRapport métier.\\n");`,
      `process.stderr.write("warn: engine diagnostics\\n");`,
    ].join("\n"));
    const { project } = fakeProject("r18");
    writeProfile(home, "p1", project);
    const result = runReviewScript(repoRoot, home, ["review", "--repo", project, "--profile", "p1"]);
    assert.equal(result.status, 0, `review failed: ${result.stderr}`);
    const id = lastSession(home, project);
    const report = readFileSync(join(sessionsRoot(home, project), id, "output", "review.md")).toString();
    assert.match(report, /Rapport métier/);
    assert.doesNotMatch(report, /> build · /, "the engine header must not leak into the report");
    assert.doesNotMatch(report, /engine diagnostics/, "stderr diagnostics must not leak into the report");
    assert.equal(readFileSync(join(sessionsRoot(home, project), id, "output", "diagnostics.log")).toString(), "warn: engine diagnostics\n");
    assert.equal(runReviewScript(repoRoot, home, ["export", "--repo", project, "--last", "--profile", "p1", "--out", "r18.md"]).status, 0);
    assert.equal(readFileSync(join(project, "deliverables", "r18.md")).toString(), report, "the exported draft must be exactly the recorded report");
    cleanup(project.split("/").slice(0, -1).join("/"));
  } finally {
    cleanup(dest);
    cleanup(home);
  }
});

test("R19 the README quickstart works from a fresh home with no keys and no network", () => {
  const home = fresh("r19-home");
  const parent = fresh("r19-proj");
  try {
    const install = spawnSync(process.execPath, [INSTALL, "--source", sourceCopy, "--home", home], { encoding: "utf8", env });
    assert.equal(install.status, 0, `installer failed: ${install.stderr}`);
    const setup = spawnSync(process.execPath, [SETUP, "--profile", join(home, "profiles", "default.json")], {
      encoding: "utf8", cwd: sourceCopy, env: { ...process.env, HOME: home },
    });
    assert.equal(setup.status, 0, `setup --profile failed: ${setup.stderr}`);
    const project = setup.stdout.trim().split("\n").at(-1);
    assert.match(setup.stdout, /profile:/, "setup must report the prepared profile");
    const review = spawnSync(process.execPath, [LAUNCHER, "review", "--repo", project], {
      encoding: "utf8", env: { ...env, TOMOE_HOME: home, HOME: home },
    });
    assert.equal(review.status, 0, `review failed: ${review.stderr}`);
    const exported = spawnSync(process.execPath, [LAUNCHER, "export", "--repo", project, "--last"], {
      encoding: "utf8", env: { ...env, TOMOE_HOME: home, HOME: home },
    });
    assert.equal(exported.status, 0, `export failed: ${exported.stderr}`);
    assert.ok(existsSync(join(project, "deliverables", "review.md")), "the draft must be written");
  } finally {
    cleanup(home);
    cleanup(parent);
  }
});

test("R20 --last selects the successful review of the requested profile", () => {
  const { parent, project } = fakeProject("r20");
  const home = fresh("r20-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "pa", project);
    writeProfile(home, "pb", project);
    assert.equal(review(home, project, "pa").status, 0);
    assert.equal(review(home, project, "pb", ["--prompt", "from-pb"]).status, 0);
    const fromA = runTomoe(home, ["export", "--repo", project, "--last", "--profile", "pa", "--out", "a.md"]);
    assert.equal(fromA.status, 0, `export for pa failed: ${fromA.stderr}`);
    assert.doesNotMatch(readFileSync(join(project, "deliverables", "a.md")).toString(), /from-pb/, "profile pa must not export pb's review");
    const fromB = runTomoe(home, ["export", "--repo", project, "--last", "--profile", "pb", "--out", "b.md"]);
    assert.equal(fromB.status, 0, `export for pb failed: ${fromB.stderr}`);
    assert.match(readFileSync(join(project, "deliverables", "b.md")).toString(), /from-pb/, "profile pb must export its own review");
    const none = runTomoe(home, ["export", "--repo", project, "--last", "--profile", "ghost"]);
    assert.notEqual(none.status, 0);
    assert.match(none.stderr, /no successful review/);
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R21 --last picks the most recent successful review even for close runs", () => {
  const { parent, project } = fakeProject("r21");
  const home = fresh("r21-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    assert.equal(review(home, project, "p1", ["--prompt", "second-round"]).status, 0);
    const sessions = sessionsOf(home, project);
    assert.equal(sessions.length, 2);
    assert.ok(sessions[0] < sessions[1], "session ids must sort chronologically");
    assert.equal(runTomoe(home, ["export", "--repo", project, "--last", "--profile", "p1", "--out", "last.md"]).status, 0);
    assert.match(readFileSync(join(project, "deliverables", "last.md")).toString(), /second-round/, "--last must select the latest review");
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R22 the root of the project and a tampered inner directory are refused as export destinations", () => {
  const { parent, project } = fakeProject("r22");
  const home = fresh("r22-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    const id = lastSession(home, project);
    const metaPath = join(sessionsRoot(home, project), id, "control", "review-meta.json");
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    writeFileSync(metaPath, JSON.stringify({ ...meta, deliverables_dir: project }, null, 2));
    const root = runTomoe(home, ["export", "--repo", project, "--session", id, "--profile", "p1"]);
    assert.notEqual(root.status, 0, "exporting to the project root itself must be refused");
    assert.match(root.stderr, /strict subdirectory/);
    writeFileSync(metaPath, JSON.stringify({ ...meta, deliverables_dir: join(project, "src") }, null, 2));
    const inner = runTomoe(home, ["export", "--repo", project, "--session", id, "--profile", "p1"]);
    assert.notEqual(inner.status, 0, "an inner directory other than the authorized one must be refused");
    assert.match(inner.stderr, /not the directory authorized/);
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R23 the workspace copy is purged after a failed session unless explicitly kept", () => {
  const dest = fresh("r23-src");
  const repoRoot = join(dest, "clone");
  const home = fresh("r23-home");
  try {
    cpSync(ROOT, repoRoot, { recursive: true });
    patchEngine(repoRoot, `process.stdout.write("> build · fictive-model-1\\n");\nprocess.exit(1);\n`);
    const { project } = fakeProject("r23");
    writeProfile(home, "p1", project);
    assert.notEqual(runReviewScript(repoRoot, home, ["review", "--repo", project, "--profile", "p1"]).status, 0);
    const id = lastSession(home, project);
    assert.ok(!existsSync(join(sessionsRoot(home, project), id, "workspace")), "the workspace must be purged by default after a failure");
    assert.notEqual(runReviewScript(repoRoot, home, ["review", "--repo", project, "--profile", "p1", "--keep-workspace"]).status, 0);
    const kept = lastSession(home, project);
    assert.ok(existsSync(join(sessionsRoot(home, project), kept, "workspace")), "--keep-workspace must keep the copy");
    cleanup(project.split("/").slice(0, -1).join("/"));
  } finally {
    cleanup(dest);
    cleanup(home);
  }
});

test("R24 a model sharing only the expected prefix is refused (exact model identity)", () => {
  const dest = fresh("r24-src");
  const repoRoot = join(dest, "clone");
  const home = fresh("r24-home");
  try {
    cpSync(ROOT, repoRoot, { recursive: true });
    patchEngine(repoRoot, `process.stdout.write("> build · fictive-model-10\\n");\nprocess.stdout.write("## Revue\\n\\nRapport.\\n");\n`);
    const { project } = fakeProject("r24");
    writeProfile(home, "p1", project);
    const result = runReviewScript(repoRoot, home, ["review", "--repo", project, "--profile", "p1"]);
    assert.notEqual(result.status, 0, "a prefix-sharing model must be refused");
    const id = lastSession(home, project);
    const sessionResult = resultOf(home, project, id);
    assert.equal(sessionResult.status, "failed");
    assert.equal(sessionResult.model_reported, "fictive-model-10");
    assert.equal(sessionResult.model_expected, "fictive-model-1");
    cleanup(project.split("/").slice(0, -1).join("/"));
  } finally {
    cleanup(dest);
    cleanup(home);
  }
});

const JSON_SCHEMA_CHECK = (value, schema, path = "$") => {
  const refusals = [];
  const check = (v, s, p) => {
    if (s.type === "object" && (typeof v !== "object" || v === null || Array.isArray(v))) return refusals.push(`${p}: must be an object`);
    if (s.type === "string" && typeof v !== "string") return refusals.push(`${p}: must be a string`);
    if (typeof v === "object" && v !== null && !Array.isArray(v)) {
      for (const key of s.required ?? []) {
        if (!(key in v)) refusals.push(`${p}.${key}: required`);
      }
      if (Object.keys(v).length < (s.minProperties ?? 0)) refusals.push(`${p}: too few properties`);
      const props = s.properties ?? {};
      const patternProps = Object.entries(s.patternProperties ?? {});
      for (const [key, child] of Object.entries(v)) {
        const childSchema = props[key] ?? patternProps.find(([pattern]) => new RegExp(pattern).test(key))?.[1];
        if (!childSchema) {
          if (s.additionalProperties === false) refusals.push(`${p}.${key}: unknown field`);
          continue;
        }
        check(child, childSchema, `${p}.${key}`);
      }
    }
    if (typeof v === "string") {
      if (v.length < (s.minLength ?? 0)) refusals.push(`${p}: too short`);
      if (s.maxLength !== undefined && v.length > s.maxLength) refusals.push(`${p}: too long`);
      if (s.pattern !== undefined && !new RegExp(s.pattern).test(v)) refusals.push(`${p}: pattern mismatch`);
    }
    if (s.const !== undefined && v !== s.const) refusals.push(`${p}: must equal ${JSON.stringify(s.const)}`);
    if (s.enum !== undefined && !s.enum.includes(v)) refusals.push(`${p}: must be one of ${JSON.stringify(s.enum)}`);
    for (const clause of s.allOf ?? []) {
      const holds = clause.if ? checkQuiet(v, clause.if) : true;
      if (clause.if && !holds) continue;
      if (clause.then) check(v, clause.then, p);
      if (clause.else && !holds) check(v, clause.else, p);
    }
  };
  const checkQuiet = (v, s) => {
    const saved = [...refusals];
    refusals.length = 0;
    check(v, s, path);
    const holds = refusals.length === 0;
    refusals.length = 0;
    refusals.push(...saved);
    return holds;
  };
  check(value, schema, path);
  return refusals;
};

const readSchema = () => JSON.parse(readFileSync(join(ROOT, "schemas", "profile.schema.json"), "utf8"));

test("R25 the published JSON Schema accepts the demo and example profiles and keeps the real adapter strict", () => {
  const schema = readSchema();
  const home = fresh("r25-home");
  try {
    const setup = spawnSync(process.execPath, [SETUP, "--profile", join(home, "profiles", "default.json")], { encoding: "utf8", cwd: ROOT });
    assert.equal(setup.status, 0, `setup --profile failed: ${setup.stderr}`);
    const demoProfile = JSON.parse(readFileSync(join(home, "profiles", "default.json"), "utf8"));
    assert.deepEqual(JSON_SCHEMA_CHECK(demoProfile, schema), [], `the demo profile must validate against the published schema: ${JSON.stringify(JSON_SCHEMA_CHECK(demoProfile, schema))}`);
    for (const name of ["profile-alpha.json", "profile-beta.json", "profile-gamma.json"]) {
      const example = JSON.parse(readFileSync(join(ROOT, "examples", "profiles", name), "utf8"));
      assert.deepEqual(JSON_SCHEMA_CHECK(example, schema), [], `${name} must validate against the published schema`);
    }
    const realAdapter = { ...demoProfile, provider: { adapter: "openai-compatible", model: "m", base_url: "https://x.example/api", launch: { provider_id: "p", model_id: "m", runtime: { npm: "@ai-sdk/openai-compatible", base_url_env: "B", api_key_env: "K" } } }, secrets: {} };
    const realRefusals = JSON_SCHEMA_CHECK(realAdapter, schema);
    assert.ok(realRefusals.some((message) => message.includes("secrets")), "an openai-compatible profile without secrets must be refused by the schema");
    const noRuntime = JSON.parse(JSON.stringify(realAdapter));
    delete noRuntime.provider.launch.runtime;
    noRuntime.secrets = { api_key: { source: "env", ref: "K" } };
    assert.ok(JSON_SCHEMA_CHECK(noRuntime, schema).some((message) => message.includes("launch.runtime")), "an openai-compatible launch without runtime must be refused by the schema");
  } finally {
    cleanup(home);
  }
});

test("R26 deliverable and demo profile creation are exclusive (no overwrite window)", () => {
  const { parent, project } = fakeProject("r26");
  const home = fresh("r26-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    const first = runTomoe(home, ["export", "--repo", project, "--last", "--out", "race.md", "--profile", "p1"]);
    assert.equal(first.status, 0);
    const second = runTomoe(home, ["export", "--repo", project, "--last", "--out", "race.md", "--profile", "p1"]);
    assert.notEqual(second.status, 0, "a concurrent creation must not overwrite the first draft");
    assert.match(second.stderr, /never overwritten/);
    const profileTarget = join(home, "profiles", "existing.json");
    writeFileSync(profileTarget, "{}");
    const setup = spawnSync(process.execPath, [SETUP, "--profile", profileTarget], { encoding: "utf8", cwd: ROOT });
    assert.notEqual(setup.status, 0, "setup --profile must refuse an existing profile");
    assert.match(setup.stderr, /never overwritten/);
    assert.equal(readFileSync(profileTarget).toString(), "{}", "the existing profile must stay untouched");
    const concurrentProfile = join(home, "profiles", "raced.json");
    const raceScript = `const { spawn } = require("node:child_process");const procs = [0,1].map(() => spawn(process.execPath, ${JSON.stringify([SETUP, "--profile", concurrentProfile])}, { cwd: ${JSON.stringify(ROOT)} }));Promise.all(procs.map((p) => new Promise((res) => p.on("exit", (code) => res(code))))).then((codes) => console.log(codes.filter((c) => c === 0).length === 1 ? "RACE-OK" : "RACE-FAIL:" + codes.join(",")));`;
    const race = spawnSync(process.execPath, ["-e", raceScript], { encoding: "utf8" });
    assert.match(race.stdout, /RACE-OK/, `concurrent profile creation must yield exactly one winner: ${race.stdout} ${race.stderr}`);
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

test("R27 an interrupted session is ignored by --last and refused for explicit export", () => {
  const { parent, project } = fakeProject("r27");
  const home = fresh("r27-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    const completedId = lastSession(home, project);
    const interruptedId = `${new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 17)}-deadbeef`;
    mkdirSync(join(sessionsRoot(home, project), interruptedId, "control"), { recursive: true });
    writeFileSync(join(sessionsRoot(home, project), interruptedId, "control", "review-meta.json"), JSON.stringify({
      session_id: interruptedId, project_key: "x", repository: project, profile_name: "p1",
      profile_path: join(home, "profiles", "p1.json"), deliverables_dir: join(project, "deliverables"),
      authorized_deliverables_dir: join(project, "deliverables"), instruction_source: "generic", built_at: new Date().toISOString(),
    }, null, 2));
    const last = runTomoe(home, ["export", "--repo", project, "--last", "--profile", "p1", "--out", "ok.md"]);
    assert.equal(last.status, 0, `--last must skip the interrupted session: ${last.stderr}`);
    const recordedId = sessionsOf(home, project).filter((id) => id !== interruptedId).at(-1);
    const okPath = join(project, "deliverables", "ok.md");
    assert.equal(readFileSync(okPath).toString(), readFileSync(join(sessionsRoot(home, project), recordedId, "output", "review.md")).toString(), "--last must export the completed review");
    const explicit = runTomoe(home, ["export", "--repo", project, "--session", interruptedId, "--profile", "p1"]);
    assert.notEqual(explicit.status, 0, "an interrupted session must not be exportable explicitly");
    assert.match(explicit.stderr, /not a completed review/);
    cleanup(project.split("/").slice(0, -1).join("/"));
  } finally {
    cleanup(parent);
    cleanup(home);
  }
});

cleanup(installedOnce);
cleanup(resolve(sourceCopy, ".."));

if (failures > 0) {
  console.error(`test-review-flow: ${failures} failure(s)`);
  process.exit(1);
}
console.log("test-review-flow: all checks passed");
