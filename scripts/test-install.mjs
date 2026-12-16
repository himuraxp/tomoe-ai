#!/usr/bin/env node

import assert from "node:assert";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sha256File } from "./release-inventory.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INSTALL = join(ROOT, "scripts/install.mjs");
const UNINSTALL = join(ROOT, "scripts/uninstall.mjs");
const LAUNCHER = join(ROOT, "bin/tomoe");

const engineWhich = spawnSync("which", ["opencode"], { encoding: "utf8" });
const ENGINE = engineWhich.status === 0 ? engineWhich.stdout.trim() : null;
if (!ENGINE) {
  console.error("test-install: the opencode binary is required (which opencode failed)");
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

const env = { ...process.env, TOMOE_OPENCODE: ENGINE };
const install = (home, source, extra = []) =>
  spawnSync(process.execPath, [INSTALL, "--source", source, "--home", home, ...extra], { encoding: "utf8", env });
const update = (home, source, extra = []) => install(home, source, ["--update", ...extra]);
const check = (home) =>
  spawnSync(process.execPath, [LAUNCHER, "--check"], { encoding: "utf8", env: { ...env, TOMOE_HOME: home } });
const runLauncher = (home, args) =>
  spawnSync(process.execPath, [LAUNCHER, ...args], { encoding: "utf8", env: { ...env, TOMOE_HOME: home } });
const uninstall = (home, extra = []) =>
  spawnSync(process.execPath, [UNINSTALL, "--home", home, ...extra], { encoding: "utf8" });

const fresh = (label) => mkdtempSync(join(tmpdir(), `tomoe-install-${label}-`));
const commitIn = (copy, message) => {
  const run = (gitArgs) =>
    spawnSync("git", ["-C", copy, "-c", "user.email=tomoe@example.invalid", "-c", "user.name=tomoe", ...gitArgs], { encoding: "utf8" });
  assert.equal(run(["add", "-A"]).status, 0, "git add failed in the source copy");
  const pending = run(["status", "--porcelain"]);
  assert.equal(pending.status, 0, "git status failed in the source copy");
  if (pending.stdout.trim() === "") return;
  const commit = run(["commit", "-m", message]);
  assert.equal(commit.status, 0, `git commit failed in the source copy: ${commit.stderr}`);
};
const copySource = (label) => {
  const dest = mkdtempSync(join(tmpdir(), `tomoe-src-${label}-`));
  const copy = join(dest, "clone");
  cpSync(ROOT, copy, { recursive: true });
  commitIn(copy, "chore: distribution snapshot for installation tests");
  return copy;
};
const releaseOf = (home) => JSON.parse(readFileSync(join(home, "manifest.json"), "utf8")).active_release;
const cleanup = (dir) => rmSync(dir, { recursive: true, force: true });

function miniProject(label) {
  const project = fresh(`proj-${label}`);
  spawnSync("git", ["init", "-q", project], { encoding: "utf8" });
  writeFileSync(join(project, "README.md"), `project ${label}\n`);
  commitIn(project, "init");
  mkdirSync(join(project, "deliverables"), { recursive: true });
  return project;
}

function sessionProfile(project, name) {
  return {
    schema_version: "1.0.0",
    name,
    language: "en",
    provider: {
      adapter: "openai-compatible",
      model: "test-model",
      base_url: "https://fictive.example/api",
      launch: {
        provider_id: "tomoe-zen",
        model_id: "euria-code-tiny",
        runtime: { npm: "@ai-sdk/openai-compatible", base_url_env: "OPENAI_BASE_URL", api_key_env: "OPENAI_API_KEY" },
      },
    },
    workdir: project,
    deliverables_dir: join(project, "deliverables"),
    capabilities: { filesystem_read: "project", filesystem_write: "explicit", shell: "deny", network: "provider-only", mcp: "off", plugins: "off", share: "off" },
    secrets: { provider_key: { source: "env", ref: "OPENAI_API_KEY" }, provider_url: { source: "env", ref: "OPENAI_BASE_URL" } },
  };
}

test("I01 clean installation produces an operational distribution", () => {
  const copy = copySource("i01");
  const home = fresh("i01");
  try {
    const result = install(home, copy);
    assert.equal(result.status, 0, `installer failed: ${result.stderr}`);
    const manifest = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    assert.equal(manifest.manifest_version, 1);
    assert.ok(manifest.active_release.startsWith("v0.1.0-"), manifest.active_release);
    assert.equal(manifest.profile_schema_version, "1.0.0");
    assert.ok(manifest.managed_files.length >= 12);
    for (const managed of manifest.managed_files) {
      assert.ok(existsSync(join(home, "releases", manifest.active_release, managed.path)), managed.path);
    }
    assert.ok(existsSync(join(home, "releases", manifest.active_release, "inventory.json")), "each release carries its own inventory");
    assert.equal(check(home).status, 0, `launcher --check failed: ${check(home).stderr}`);
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I02 running the installer twice without changes performs no mutation", () => {
  const copy = copySource("i02");
  const home = fresh("i02");
  try {
    mkdirSync(join(home, "profiles"), { recursive: true });
    writeFileSync(join(home, "profiles", "keep.json"), readFileSync(join(copy, "examples/profiles/profile-alpha.json"), "utf8"));
    assert.equal(install(home, copy).status, 0);
    const before = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    const releasesBefore = readFileSync(join(home, "releases", before.active_release, "adapters/README.md"), "utf8");
    const second = install(home, copy);
    assert.equal(second.status, 0, `second installer run failed: ${second.stderr}`);
    assert.match(second.stdout, /without mutation/);
    const after = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    assert.deepEqual(after, before, "the manifest must be untouched by a no-mutation reinstall");
    assert.equal(readFileSync(join(home, "releases", after.active_release, "adapters/README.md"), "utf8"), releasesBefore);
    assert.ok(existsSync(join(home, "profiles", "keep.json")), "profiles must survive a reinstall");
    assert.equal(check(home).status, 0);
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I03 installation survives moving the source clone away", () => {
  const copy = copySource("i03");
  const home = fresh("i03");
  try {
    assert.equal(install(home, copy).status, 0);
    cleanup(copy);
    assert.equal(check(home).status, 0, "installation must not depend on the source clone");
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I04 two independent installations keep distinct profiles", () => {
  const copy = copySource("i04");
  const homeA = fresh("i04a");
  const homeB = fresh("i04b");
  try {
    assert.equal(install(homeA, copy, ["--profile", join(copy, "examples/profiles/profile-alpha.json")]).status, 0);
    assert.equal(install(homeB, copy, ["--profile", join(copy, "examples/profiles/profile-gamma.json")]).status, 0);
    assert.ok(existsSync(join(homeA, "profiles/profile-alpha.json")));
    assert.ok(existsSync(join(homeB, "profiles/profile-gamma.json")));
    assert.ok(!existsSync(join(homeA, "profiles/profile-gamma.json")));
    assert.equal(check(homeA).status, 0);
    assert.equal(check(homeB).status, 0);
  } finally {
    cleanup(homeA);
    cleanup(homeB);
    cleanup(copy);
  }
});

test("I05 modified tracked source refuses before any mutation", () => {
  const copy = copySource("i05");
  const home = fresh("i05");
  try {
    assert.equal(install(home, copy).status, 0);
    const manifestBefore = readFileSync(join(home, "manifest.json"), "utf8");
    writeFileSync(join(copy, "scripts/session.mjs"), "// tampered\n");
    const refused = update(home, copy);
    assert.equal(refused.status, 2, "a dirty source must be refused");
    assert.match(refused.stderr, /modified tracked files/);
    assert.equal(readFileSync(join(home, "manifest.json"), "utf8"), manifestBefore, "no mutation may happen on refusal");
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I06 interrupted first installation recovers on rerun", () => {
  const copy = copySource("i06");
  const home = fresh("i06");
  try {
    mkdirSync(join(home, "staging/scripts"), { recursive: true });
    writeFileSync(join(home, "staging/scripts/session.mjs"), "truncated garbage");
    const rerun = install(home, copy);
    assert.equal(rerun.status, 0, `installation must clean a partial staging: ${rerun.stderr}`);
    assert.equal(check(home).status, 0);
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I07 interrupted update keeps the old release operational", () => {
  const copy = copySource("i07");
  const home = fresh("i07");
  try {
    assert.equal(install(home, copy).status, 0);
    const oldRelease = releaseOf(home);
    mkdirSync(join(home, "staging/scripts"), { recursive: true });
    writeFileSync(join(home, "staging/scripts/session.mjs"), "truncated garbage");
    assert.equal(check(home).status, 0, "the active release must stay operational while a staging exists");
    const readme = join(copy, "adapters/README.md");
    writeFileSync(readme, `${readFileSync(readme, "utf8")}\nI07 marker\n`);
    commitIn(copy, "chore: distribution change");
    assert.equal(update(home, copy).status, 0);
    assert.notEqual(releaseOf(home), oldRelease);
    assert.equal(check(home).status, 0);
    assert.ok(existsSync(join(home, "releases", oldRelease)), "the previous release is kept until the next successful update");
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I08 compatible update replaces managed files and preserves profiles", () => {
  const copy = copySource("i08");
  const home = fresh("i08");
  try {
    assert.equal(install(home, copy, ["--profile", join(copy, "examples/profiles/profile-alpha.json")]).status, 0);
    const first = releaseOf(home);
    const readme = join(copy, "adapters/README.md");
    writeFileSync(readme, `${readFileSync(readme, "utf8")}\nI08 marker\n`);
    commitIn(copy, "chore: distribution change");
    const updated = update(home, copy);
    assert.equal(updated.status, 0, `update failed: ${updated.stderr}`);
    const manifest = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    assert.notEqual(manifest.active_release, first);
    assert.equal(manifest.previous_release, first);
    assert.match(readFileSync(join(home, "releases", manifest.active_release, "adapters/README.md"), "utf8"), /I08 marker/);
    assert.ok(existsSync(join(home, "profiles/profile-alpha.json")));
    assert.equal(check(home).status, 0);
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I09 profile schema change refuses the update without mutation", () => {
  const copy = copySource("i09");
  const home = fresh("i09");
  try {
    assert.equal(install(home, copy).status, 0);
    const manifestBefore = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    const tampered = { ...manifestBefore, profile_schema_version: "9.9.9" };
    writeFileSync(join(home, "manifest.json"), JSON.stringify(tampered, null, 2));
    const readme = join(copy, "adapters/README.md");
    writeFileSync(readme, `${readFileSync(readme, "utf8")}\nI09 marker\n`);
    commitIn(copy, "chore: distribution change");
    const refused = update(home, copy);
    assert.equal(refused.status, 2, "a schema change must refuse the update (V0 rule)");
    assert.match(refused.stderr, /migration/);
    assert.ok(!readFileSync(join(home, "releases", manifestBefore.active_release, "adapters/README.md"), "utf8").includes("I09 marker"), "no managed file may change on refusal");
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I10 locally altered managed files are preserved in every release", () => {
  const copy = copySource("i10");
  const home = fresh("i10");
  try {
    assert.equal(install(home, copy).status, 0);
    const first = releaseOf(home);
    const readme = join(copy, "adapters/README.md");
    writeFileSync(readme, `${readFileSync(readme, "utf8")}\nI10 marker\n`);
    commitIn(copy, "chore: distribution change");
    assert.equal(update(home, copy).status, 0);
    const previousFile = join(home, "releases", first, "adapters/README.md");
    writeFileSync(previousFile, `${readFileSync(previousFile, "utf8")}\nlocal edit in previous release\n`);
    const result = uninstall(home);
    assert.equal(result.status, 0, `uninstall failed: ${result.stderr}`);
    assert.match(result.stderr ?? result.stdout, /preserved/);
    assert.ok(existsSync(previousFile), "the altered file in the previous release must survive via its inventory");
    assert.ok(!existsSync(join(home, "manifest.json")), "manifest removed");
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I11 standard uninstall removes the distribution and keeps user data", () => {
  const copy = copySource("i11");
  const home = fresh("i11");
  try {
    assert.equal(install(home, copy, ["--profile", join(copy, "examples/profiles/profile-alpha.json")]).status, 0);
    mkdirSync(join(home, "state"), { recursive: true });
    writeFileSync(join(home, "state", "session-trace.json"), "{}");
    writeFileSync(join(home, "unknown-user-file.txt"), "keep me");
    const result = uninstall(home);
    assert.equal(result.status, 0);
    assert.ok(!existsSync(join(home, "releases")));
    assert.ok(!existsSync(join(home, "staging")));
    assert.ok(!existsSync(join(home, "bin/tomoe")));
    assert.ok(!existsSync(join(home, "manifest.json")));
    assert.ok(existsSync(join(home, "profiles/profile-alpha.json")), "profiles are preserved");
    assert.ok(existsSync(join(home, "state/session-trace.json")), "state is preserved");
    assert.ok(existsSync(join(home, "unknown-user-file.txt")), "unknown files are preserved");
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I12 purge removes Tomoe data and never unknown user files", () => {
  const copy = copySource("i12");
  const home = fresh("i12");
  try {
    assert.equal(install(home, copy, ["--profile", join(copy, "examples/profiles/profile-alpha.json")]).status, 0);
    writeFileSync(join(home, "unknown-user-file.txt"), "keep me too");
    const refused = uninstall(home, ["--purge"]);
    assert.equal(refused.status, 2, "purge without --yes must be refused");
    const purged = uninstall(home, ["--purge", "--yes"]);
    assert.equal(purged.status, 0, `purge failed: ${purged.stderr}`);
    assert.ok(!existsSync(join(home, "releases")), "distribution removed by purge");
    assert.ok(!existsSync(join(home, "profiles")), "Tomoe profiles removed by purge");
    assert.ok(!existsSync(join(home, "manifest.json")), "manifest removed by purge");
    assert.ok(existsSync(join(home, "unknown-user-file.txt")), "unknown files must survive a purge");
    const home2 = fresh("i12b");
    try {
      assert.equal(install(home2, copy).status, 0);
      assert.equal(uninstall(home2, ["--purge", "--yes"]).status, 0);
      assert.ok(!existsSync(home2), "without unknown files the whole home is removed by purge");
    } finally {
      cleanup(home2);
    }
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I13 unsafe release paths and unreadable manifests refuse removal", () => {
  const copy = copySource("i13");
  const home = fresh("i13");
  try {
    assert.equal(install(home, copy).status, 0);
    const outside = fresh("i13-target");
    const secretOutside = join(outside, "escape-target.txt");
    writeFileSync(secretOutside, "outside\n");
    const release = releaseOf(home);
    symlinkSync(secretOutside, join(home, "releases", release, "scripts/escape.mjs"));
    const manifest = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    manifest.managed_files.push({ path: "scripts/escape.mjs", sha256: "0".repeat(64) });
    writeFileSync(join(home, "manifest.json"), JSON.stringify(manifest, null, 2));
    const refused = uninstall(home);
    assert.equal(refused.status, 2, "a managed path resolving physically outside the release must be refused");
    assert.match(refused.stderr, /outside/);
    assert.ok(existsSync(join(home, "releases", release)), "nothing is removed on refusal");
    assert.ok(existsSync(realpathSync(secretOutside)), "the outside target is untouched");

    const home2 = fresh("i13b");
    try {
      assert.equal(install(home2, copy).status, 0);
      writeFileSync(join(home2, "manifest.json"), "{corrupted");
      assert.equal(uninstall(home2).status, 2, "a corrupted manifest must refuse the uninstall");
      assert.equal(update(home2, copy).status, 2, "a corrupted manifest must refuse the update");
      assert.equal(uninstall(home2, ["--purge", "--yes"]).status, 2, "a corrupted manifest must also refuse the purge");
      assert.ok(existsSync(join(home2, "releases")), "nothing is removed while ownership cannot be established");
    } finally {
      cleanup(home2);
    }
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I14 the verified engine is the engine that actually runs", () => {
  const copy = copySource("i14");
  const home = fresh("i14");
  const engines = fresh("i14-engines");
  try {
    assert.equal(install(home, copy).status, 0);
    const manifest = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    manifest.opencode.sha256 = "0".repeat(64);
    writeFileSync(join(home, "manifest.json"), JSON.stringify(manifest, null, 2));
    const tampered = runLauncher(home, ["--check"]);
    assert.equal(tampered.status, 2, "the launcher must refuse a changed engine fingerprint");
    assert.match(tampered.stderr, /changed since the installation/);

    const traceA = join(engines, "trace-a.log");
    const traceB = join(engines, "trace-b.log");
    const fake = (trace) => `#!/bin/bash\necho "engine ran" >> ${trace}\nexit 0\n`;
    const engineA = join(engines, "engine-a");
    const engineB = join(engines, "opencode");
    writeFileSync(engineA, fake(traceA));
    writeFileSync(engineB, fake(traceB));
    chmodSync(engineA, 0o755);
    chmodSync(engineB, 0o755);

    manifest.opencode = { version: "fake-a", sha256: sha256File(engineA) };
    writeFileSync(join(home, "manifest.json"), JSON.stringify(manifest, null, 2));

    const project = miniProject("i14");
    const profile = sessionProfile(project, "engine-binding");
    const profilePath = join(engines, "profile.json");
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    const release = releaseOf(home);
    const session = join(engines, "session");
    const prepared = spawnSync(process.execPath, [join(home, "releases", release, "scripts/prepare-workspace.mjs"), "--profile", profilePath, "--repo", project, "--out", session], { encoding: "utf8" });
    assert.equal(prepared.status, 0, `prepare-workspace failed: ${prepared.stderr}`);

    const run = spawnSync(process.execPath, [join(home, "bin/tomoe"), "--session", session, "--mode", "review", "--prompt", "ok"], {
      encoding: "utf8",
      env: { ...env, TOMOE_HOME: home, TOMOE_OPENCODE: engineA, PATH: `${engines}:${process.env.PATH ?? ""}` },
    });
    assert.notEqual(run.status, 0, "the fake engine cannot answer: the session must refuse");
    assert.ok(existsSync(traceA), "the explicitly selected engine must be the one executed through the installed launcher");
    assert.ok(!existsSync(traceB), "an engine resolved from PATH must never run when an explicit engine is verified");
  } finally {
    cleanup(home);
    cleanup(copy);
    cleanup(engines);
  }
});

test("I15 an ignored file in the clone is never distributed", () => {
  const copy = copySource("i15");
  const home = fresh("i15");
  try {
    const exclude = join(copy, ".git/info/exclude");
    writeFileSync(exclude, `${readFileSync(exclude, "utf8")}\nscripts/ambient-ignored.mjs\n`);
    writeFileSync(join(copy, "scripts/ambient-ignored.mjs"), "export const ambient = true;\n");
    assert.equal(install(home, copy).status, 0);
    const release = releaseOf(home);
    assert.ok(!existsSync(join(home, "releases", release, "scripts/ambient-ignored.mjs")), "ignored files must not be copied");
    assert.equal(check(home).status, 0);
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I16 a prepared but non-activated staging never breaks the active release", () => {
  const copy = copySource("i16");
  const home = fresh("i16");
  try {
    assert.equal(install(home, copy).status, 0);
    const active = releaseOf(home);
    mkdirSync(join(home, "staging/scripts"), { recursive: true });
    writeFileSync(join(home, "staging/scripts/session.mjs"), "complete but never activated");
    assert.equal(check(home).status, 0, "the active release must stay operational with a prepared staging present");
    const readme = join(copy, "adapters/README.md");
    writeFileSync(readme, `${readFileSync(readme, "utf8")}\nI16 marker\n`);
    commitIn(copy, "chore: distribution change");
    assert.equal(update(home, copy).status, 0);
    assert.notEqual(releaseOf(home), active);
    assert.equal(check(home).status, 0);
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I17 an existing profile is never overwritten automatically", () => {
  const copy = copySource("i17");
  const home = fresh("i17");
  try {
    const profilePath = join(copy, "examples/profiles/profile-alpha.json");
    assert.equal(install(home, copy, ["--profile", profilePath]).status, 0);
    const before = readFileSync(join(home, "profiles/profile-alpha.json"), "utf8");
    const modified = JSON.parse(before);
    modified.name = "alpha-renamed";
    const modifiedPath = join(copy, "profile-alpha.json");
    writeFileSync(modifiedPath, JSON.stringify(modified, null, 2));
    const refused = update(home, copy, ["--profile", modifiedPath]);
    assert.equal(refused.status, 2, "overwriting an existing different profile must be refused");
    assert.match(refused.stderr, /overwrite is forbidden/);
    assert.equal(readFileSync(join(home, "profiles/profile-alpha.json"), "utf8"), before, "the existing profile must be untouched");
    const identical = install(home, copy, ["--profile", profilePath]);
    assert.equal(identical.status, 0, `reinstalling the same profile must succeed: ${identical.stderr}`);
    assert.equal(readFileSync(join(home, "profiles/profile-alpha.json"), "utf8"), before);
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I18 cleaning after activation preserves altered files from older releases", () => {
  const copy = copySource("i18");
  const home = fresh("i18");
  try {
    assert.equal(install(home, copy).status, 0);
    const v1 = releaseOf(home);
    const v1Readme = join(home, "releases", v1, "adapters/README.md");
    writeFileSync(v1Readme, `${readFileSync(v1Readme, "utf8")}\nlocal edit kept in v1\n`);
    const bump = (marker) => {
      const readme = join(copy, "adapters/README.md");
      writeFileSync(readme, `${readFileSync(readme, "utf8")}\n${marker}\n`);
      commitIn(copy, `chore: ${marker}`);
    };
    bump("I18 v2");
    assert.equal(update(home, copy).status, 0);
    const v2 = releaseOf(home);
    bump("I18 v3");
    const updated = update(home, copy);
    assert.equal(updated.status, 0, `third update failed: ${updated.stderr}`);
    const v3 = releaseOf(home);
    assert.notEqual(v3, v2);
    assert.match(readFileSync(join(home, "releases", v3, "adapters/README.md"), "utf8"), /I18 v3/);
    assert.ok(existsSync(join(home, "releases", v2)), "the previous release is kept");
    assert.ok(existsSync(v1Readme), "the locally altered file of the oldest release must survive its inventory-based cleanup");
    assert.match(readFileSync(v1Readme, "utf8"), /local edit kept in v1/);
    assert.equal(check(home).status, 0);
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I19 an interrupted launcher replacement is repaired by reinstalling", () => {
  const copy = copySource("i19");
  const home = fresh("i19");
  try {
    assert.equal(install(home, copy).status, 0);
    rmSync(join(home, "bin/tomoe"), { force: true });
    const rerun = install(home, copy);
    assert.equal(rerun.status, 0, `reinstall must repair the launcher: ${rerun.stderr}`);
    assert.match(rerun.stdout, /restored/);
    assert.equal(check(home).status, 0, "the installation must be operational again after the repair");
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I20 a redirected release directory is preserved and never traversed", () => {
  const copy = copySource("i20");
  const home = fresh("i20");
  const outside = fresh("i20-target");
  try {
    assert.equal(install(home, copy).status, 0);
    const target = join(outside, "redirected-release");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "precious.txt"), "do not touch");
    symlinkSync(target, join(home, "releases", "redirected-release"));
    const result = uninstall(home);
    assert.equal(result.status, 0, `uninstall failed: ${result.stderr}`);
    assert.match(result.stderr ?? result.stdout, /redirected/);
    assert.ok(existsSync(join(target, "precious.txt")), "the redirected target must be untouched");
    assert.ok(existsSync(join(home, "releases", "redirected-release")), "the redirected entry is preserved");
    assert.ok(!existsSync(join(home, "manifest.json")), "the managed distribution is still removed");
  } finally {
    cleanup(home);
    cleanup(copy);
    cleanup(outside);
  }
});

test("I21 an inventory with an invalid fingerprint never authorizes removal", () => {
  const copy = copySource("i21");
  const home = fresh("i21");
  try {
    assert.equal(install(home, copy).status, 0);
    const release = releaseOf(home);
    const target = join(home, "releases", release, "adapters/README.md");
    const inventoryPath = join(home, "releases", release, "inventory.json");
    const inventory = JSON.parse(readFileSync(inventoryPath, "utf8"));
    inventory.managed_files[0].sha256 = "not-a-fingerprint";
    writeFileSync(inventoryPath, JSON.stringify(inventory, null, 2));
    const result = uninstall(home);
    assert.equal(result.status, 0, `uninstall failed: ${result.stderr}`);
    assert.match(result.stderr ?? result.stdout, /invalid inventory|preserved/);
    assert.ok(existsSync(target), "no file may be removed under an invalid inventory");
    assert.ok(existsSync(inventoryPath), "the invalid inventory is kept with the release it describes");
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

process.exit(failures === 0 ? 0 : 1);
