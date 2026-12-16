#!/usr/bin/env node

import assert from "node:assert";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

const runTomoe = (home, args) =>
  spawnSync(process.execPath, [LAUNCHER, ...args], { encoding: "utf8", env: { ...env, TOMOE_HOME: home } });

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
  mkdirSync(join(project, "deliverables"), { recursive: true });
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

test("R01 a review on the fictive project records a session with a review result and no leftover workspace", () => {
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
    assert.ok(!existsSync(join(sessionDir, "workspace")), "the workspace copy must be purged after a successful review");
    assert.match(result.stdout, new RegExp(sessions[0]), "the session id must be printed");
    const meta = metaOf(home, project, sessions[0]);
    assert.equal(meta.repository, project);
    assert.equal(meta.instruction_source, "generic");
    assert.ok(meta.project_key.endsWith(meta.project_key.split("-").pop()) && /^[a-z0-9-]+$/.test(meta.project_key), meta.project_key);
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
    const customMeta = metaOf(home, project, sessions[1]);
    assert.equal(customMeta.profile_name, "p1");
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

test("R06 export --last writes the deliverable into the project as an untracked file", () => {
  const { parent, project } = fakeProject("r06");
  const home = fresh("r06-home");
  try {
    cpSync(installedOnce, home, { recursive: true });
    writeProfile(home, "p1", project);
    assert.equal(review(home, project, "p1").status, 0);
    const before = spawnSync("git", ["-C", project, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout;
    const result = runTomoe(home, ["export", "--repo", project, "--last", "--profile", "p1"]);
    assert.equal(result.status, 0, `export failed: ${result.stderr}`);
    const deliverable = join(project, "deliverables", "review.md");
    assert.ok(existsSync(deliverable), "the deliverable must exist in the project");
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

test("R08 the export destination is confined to the original project even with tampered metadata", () => {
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
    assert.match(result.stderr, /outside the original project/);
    assert.equal(readdirSync(join(outside, "deliverables")).length, 0, "nothing may be written outside");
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

test("R11 the fictive engine is deterministic for the same diff", () => {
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
    assert.match(first, /fictive-model-1/, "the pinned model must appear in the review");
    assert.match(first, /tasklist\.mjs/, "the changed file must be reported");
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
    assert.match(missing.stderr, /validate-profile\.mjs/);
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
    for (const field of ["session_id", "project_key", "repository", "profile_path", "deliverables_dir", "instruction_source", "built_at"]) {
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
    const check = runTomoe(home, ["--check"]);
    assert.equal(check.status, 0, `--check failed: ${check.stderr}`);
    const help = runTomoe(home, ["--help"]);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /tomoe review/);
    assert.match(help.stdout, /tomoe export/);
  } finally {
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
