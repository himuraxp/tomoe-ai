#!/usr/bin/env node

import assert from "node:assert";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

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
    assert.equal(check(home).status, 0, `launcher --check failed: ${check(home).stderr}`);
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I02 reinstalling the same source is idempotent", () => {
  const copy = copySource("i02");
  const home = fresh("i02");
  try {
    mkdirSync(join(home, "profiles"), { recursive: true });
    writeFileSync(join(home, "profiles", "keep.json"), readFileSync(join(copy, "examples/profiles/profile-alpha.json"), "utf8"));
    assert.equal(install(home, copy).status, 0);
    const before = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    const updated = update(home, copy);
    assert.equal(updated.status, 0, `update failed: ${updated.stderr}`);
    const after = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    assert.equal(after.active_release, before.active_release);
    assert.equal(after.source_commit, before.source_commit);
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

test("I10 locally altered managed file is preserved by uninstall", () => {
  const copy = copySource("i10");
  const home = fresh("i10");
  try {
    assert.equal(install(home, copy).status, 0);
    const release = releaseOf(home);
    const target = join(home, "releases", release, "adapters/README.md");
    writeFileSync(target, `${readFileSync(target, "utf8")}\nlocal edit\n`);
    const result = uninstall(home);
    assert.equal(result.status, 0, `uninstall failed: ${result.stderr}`);
    assert.match(result.stderr ?? result.stdout, /preserved/);
    assert.ok(existsSync(target), "the locally modified file must survive");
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

test("I12 purge removes everything only after confirmation", () => {
  const copy = copySource("i12");
  const home = fresh("i12");
  try {
    assert.equal(install(home, copy).status, 0);
    const refused = uninstall(home, ["--purge"]);
    assert.equal(refused.status, 2, "purge without --yes must be refused");
    assert.equal(uninstall(home, ["--purge", "--yes"]).status, 0);
    assert.ok(!existsSync(home), "purge removes the whole home");
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I13 unsafe manifest paths and corrupted manifests refuse removal", () => {
  const copy = copySource("i13");
  const home = fresh("i13");
  try {
    assert.equal(install(home, copy).status, 0);
    const manifest = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    manifest.managed_files = [{ path: "../../escape/secret", sha256: "x" }];
    writeFileSync(join(home, "manifest.json"), JSON.stringify(manifest));
    const refused = uninstall(home);
    assert.equal(refused.status, 2, "a managed path outside the release must be refused");
    assert.match(refused.stderr, /unsafe managed path/);
    assert.ok(existsSync(join(home, "releases")), "nothing is removed on refusal");

    const home2 = fresh("i13b");
    try {
      assert.equal(install(home2, copy).status, 0);
      writeFileSync(join(home2, "manifest.json"), "{corrupted");
      assert.equal(uninstall(home2).status, 2, "a corrupted manifest must refuse the uninstall");
      assert.equal(update(home2, copy).status, 2, "a corrupted manifest must refuse the update");
      assert.equal(uninstall(home2, ["--purge", "--yes"]).status, 0);
    } finally {
      cleanup(home2);
    }
  } finally {
    cleanup(home);
    cleanup(copy);
  }
});

test("I14 a changed engine fingerprint is detected at launch", () => {
  const copy = copySource("i14");
  const home = fresh("i14");
  try {
    assert.equal(install(home, copy).status, 0);
    const manifest = JSON.parse(readFileSync(join(home, "manifest.json"), "utf8"));
    manifest.opencode.sha256 = "0".repeat(64);
    writeFileSync(join(home, "manifest.json"), JSON.stringify(manifest, null, 2));
    const result = runLauncher(home, ["--check"]);
    assert.equal(result.status, 2, "the launcher must refuse a changed engine fingerprint");
    assert.match(result.stderr, /changed since the installation/);
  } finally {
    cleanup(home);
    cleanup(copy);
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

process.exit(failures === 0 ? 0 : 1);
