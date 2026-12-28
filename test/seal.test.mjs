import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync,
  rmSync, statSync, symlinkSync, truncateSync, writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const hash = input => createHash("sha256").update(input).digest("hex");
const result = ".synrex-seal/receipt.json";

function fixture(t, format = "sha1") {
  const temp = mkdtempSync(join(tmpdir(), "seal-test-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const cwd = join(temp, "repo");
  mkdirSync(cwd);
  const path = name => join(cwd, name);
  const write = (name, data) => writeFileSync(path(name), data);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_CEILING_DIRECTORIES: temp,
    GIT_AUTHOR_NAME: "Seal", GIT_COMMITTER_NAME: "Seal",
    GIT_AUTHOR_EMAIL: "seal@example.invalid", GIT_COMMITTER_EMAIL: "seal@example.invalid",
    LC_ALL: "C",
  });
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  git("init", "-q", "--template=", "--object-format=" + format);
  write(".gitignore", "*.local\n");
  write("a", "one\n");
  write("b", "old\n");
  git("add", ".");
  git("commit", "-qm", "base");

  function run(...args) {
    return spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8", timeout: 30_000 });
  }
  function ok(...args) {
    const p = run(...args);
    assert.equal(p.status, 0, p.stderr);
    return p.stdout;
  }
  function fail(regex, ...args) {
    const p = run(...args);
    assert.equal(p.status, 1, p.stdout + p.stderr);
    assert.match(p.stderr, regex);
  }
  const seal = () => ok("test", "--", process.execPath, "-e", "require('node:assert').ok(1)");
  const receipt = () => JSON.parse(readFileSync(path(result), "utf8"));
  return { cwd, env, temp, path, write, git, run, ok, fail, seal, receipt };
}

test("a passing receipt binds path, class, raw bytes, permissions, HEAD, index and test outcome", t => {
  const f = fixture(t);
  f.write("a", "two\n");
  f.write("new", "data");
  f.seal();
  const r = f.receipt();
  assert.equal(r.baselineSha, f.git("rev-parse", "HEAD"));
  assert.equal(r.passed, true);
  assert.equal(r.test.exitCode, 0);
  assert.equal(r.files.length, 4);
  assert.match(r.indexSha256, /^[0-9a-f]{64}$/);
  assert.equal(r.files.find(x => x.path === "a").sha256, hash("two\n"));
  assert.equal(r.files.find(x => x.path === "new").kind, "untracked");
  assert.ok(f.ok("verify").includes(r.fingerprint));
  assert.equal(statSync(f.path(result)).mode & 0o777, 0o600);
  f.write("new", "DATA");
  f.fail(/untracked "new" content changed/, "verify");
  f.write("new", "data");
  f.write("a", "six\n");
  f.fail(/tracked "a" content changed/, "verify");
  f.write("a", "two\n");
  chmodSync(f.path("a"), 0o755);
  f.fail(/mode changed/, "verify");
  rmSync(f.path("a"));
  f.fail(/deleted/, "verify");
});

test("a staged-only change invalidates a receipt even when all worktree bytes are restored", t => {
  const f = fixture(t);
  f.seal();
  f.write("a", "stage only");
  f.git("add", "a");
  f.write("a", "one\n");
  f.fail(/index changed/, "verify");
  f.git("update-index", "--assume-unchanged", "b");
  f.fail(/unsupported index flags/, "verify");
});

test("intent-to-add and staged empty files are distinct index states", t => {
  const f = fixture(t);
  f.write("empty", "");
  f.git("add", "-N", "empty");
  f.seal();
  f.git("add", "empty");
  f.fail(/index changed/, "verify");
});

test("staged binary content is rejected even when the working copy is text", t => {
  const f = fixture(t);
  f.write("a", "stage\0");
  f.git("add", "a");
  f.write("a", "one\n");
  f.fail(/binary staged diff/, "test", "--", "true");
});

test("a commit with an identical tree is a different baseline", t => {
  const f = fixture(t);
  f.seal();
  f.git("commit", "--allow-empty", "-qm", "advance");
  f.fail(/baselineSha changed/, "verify");
});

test("ignore rules, new ignored files and existing ignored inputs cannot disappear silently", t => {
  const f = fixture(t);
  f.seal();
  f.write(".gitignore", "*.local\nlate\n");
  f.fail(/\.gitignore.*changed/, "verify");
  f.write("late", "secret contents");
  f.fail(/ignored input: "late"/, "verify");
  f.fail(/ignored input/, "test", "--", process.execPath, "-e", "throw Error('never reached')");
  const r = f.receipt();
  assert.equal(r.test.exitCode, null);
  assert.equal(r.passed, false);
  const file = r.files.find(x => x.path === "late");
  assert.equal(file.kind, "ignored");
  assert.equal(file.sha256, hash("secret contents"));
  assert.ok(!JSON.stringify(r).includes("secret contents"));
  rmSync(f.path("late"));
  f.fail(/no passing test/, "verify");
});

test("NUL and size checks include late files, staged additions and changed tracked bytes", t => {
  const f = fixture(t);
  f.write("new", Buffer.alloc(128 * 1024, 65));
  f.seal();
  f.write("late", Buffer.from([1, 0, 1]));
  f.fail(/binary.*untracked.*late/, "verify");
  f.git("add", "late");
  f.fail(/binary.*tracked.*late/, "verify");
  f.write("late", Buffer.alloc(128 * 1024 + 1, 65));
  f.fail(/oversize.*late/, "verify");
  f.write("late", "text");
  f.write("a", "test\0");
  f.fail(/binary.*tracked.*"a"/, "verify");
});

test("a pre-existing committed asset stays in the SHA-256 inventory", t => {
  const f = fixture(t);
  f.write("asset", Buffer.alloc(150_000));
  f.git("add", "asset");
  f.git("commit", "-qm", "asset");
  f.seal();
  assert.equal(f.receipt().files.find(x => x.path === "asset").sha256, hash(Buffer.alloc(150_000)));
  f.ok("verify");
});

test("test failures, launch errors and mutation during the test revoke earlier success", t => {
  const f = fixture(t);
  f.seal();
  f.fail(/exit 17/, "test", "--", process.execPath, "-e", "process.exit(17)");
  assert.equal(f.receipt().test.exitCode, 17);
  f.fail(/no passing test/, "verify");
  f.fail(/ENOENT/, "test", "--", "./nonexistent");
  f.fail(/no passing test/, "verify");
  f.fail(/content changed/, "test", "--", process.execPath, "-e", 'require("node:fs").writeFileSync("a","new")');
  assert.equal(f.receipt().test.exitCode, 0);
  assert.equal(f.receipt().passed, false);
  f.write("a", "one\n");
  f.fail(/no passing test/, "verify");
});

test("malformed, missing and accidentally edited receipts are rejected", t => {
  const f = fixture(t);
  f.fail(/missing receipt/, "verify");
  f.seal();
  const r = f.receipt();
  r.test.exitCode = 23;
  f.write(result, JSON.stringify(r));
  f.fail(/invalid receipt/, "verify");
  f.write(result, "{");
  f.fail(/FAIL verify/, "verify");
  assert.equal(f.run("test", "--").status, 2);
  assert.equal(f.run("merge").status, 2);
  assert.equal(f.run("verify", "--force").status, 2);
});

test("reserved path cannot be tracked, linked or used to hide other inputs", t => {
  const f = fixture(t);
  symlinkSync(f.temp, f.path(".synrex-seal"));
  f.fail(/unsafe receipt directory/, "test", "--", "true");
  rmSync(f.path(".synrex-seal"));
  f.seal();
  f.write(".synrex-seal/extra", "unbound");
  f.fail(/new untracked/, "verify");
  rmSync(f.path(result));
  linkSync(f.path("a"), f.path(result));
  f.fail(/unsafe receipt file/, "verify");
  rmSync(f.path(result));
  f.write(result, "tracked");
  f.git("add", result);
  f.fail(/reserved receipt path/, "test", "--", "true");
  assert.equal(readFileSync(f.path(result), "utf8"), "tracked");
});

test("cache directory segments are skipped at any depth and kept out of the patch", t => {
  const f = fixture(t);
  mkdirSync(f.path("build"));
  f.write("build/tracked", "original");
  f.git("add", "build");
  f.git("commit", "-qm", "cache");
  f.write("a", "edit");
  f.seal();
  f.write("build/tracked", "cache");
  for (const dir of ["node_modules", ".venv", "dist", "build"]) {
    mkdirSync(f.path("nested/" + dir), { recursive: true });
    f.write("nested/" + dir + "/x.local", "\0");
  }
  f.ok("verify");
  f.ok("export", "--out", "../cache.patch");
  assert.doesNotMatch(readFileSync(f.path("../cache.patch"), "utf8"), /cache|build|\.local/);
  f.write("builder", "new");
  f.fail(/builder/, "verify");
});

test("untracked symlinks, special files, nested repositories and invalid UTF-8 names fail closed", t => {
  const f = fixture(t);
  symlinkSync("../outside", f.path("link"));
  f.fail(/unsupported symlink/, "test", "--", "true");
  rmSync(f.path("link"));
  execFileSync("mkfifo", [f.path("pipe")]);
  f.fail(/unsupported file/, "test", "--", "true");
  rmSync(f.path("pipe"));
  mkdirSync(f.path("nested/.git"), { recursive: true });
  f.fail(/nested Git/, "test", "--", "true");
  rmSync(f.path("nested"), { recursive: true });
  writeFileSync(Buffer.concat([Buffer.from(f.cwd + "/"), Buffer.from([0xff])]), "broken");
  f.fail(/utf-8/i, "test", "--", "true");
});

test("snapshot limits are failures, never truncated successes", t => {
  const f = fixture(t);
  f.write("huge", "");
  truncateSync(f.path("huge"), 32 * 1024 * 1024 + 1);
  f.fail(/snapshot byte limit/, "test", "--", "true");
  rmSync(f.path("huge"));
  for (let i = 0; i < 4096; i++) f.write("item-" + i, "");
  f.fail(/snapshot file limit/, "test", "--", "true");
});

for (const format of ["sha1", "sha256"]) {
  test(`${format} patch round trip preserves final bytes, modes, deletions, symlinks and unusual paths`, t => {
    const f = fixture(t, format);
    const output = join(f.temp, "review patch");
    const odd = "new name\t🌱\ndoc";
    f.write("a", "staged\n");
    f.git("add", "a");
    f.write("a", "final\n");
    chmodSync(f.path("a"), 0o755);
    rmSync(f.path("b"));
    f.write(odd, "one\r\ntwo\r\n");
    f.write(":new", "literal");
    f.write("blank", "");
    symlinkSync("a", f.path("link"));
    f.git("add", "link");
    const before = f.git("count-objects", "-v");
    const index = readFileSync(f.path(".git/index"));
    f.seal();
    f.ok("export", "--out", output);
    assert.equal(f.git("count-objects", "-v"), before);
    assert.deepEqual(readFileSync(f.path(".git/index")), index);
    f.ok("verify");
    const patch = readFileSync(output);
    assert.equal(readFileSync(output + ".sha256", "utf8"), hash(patch) + "  review patch\n");
    assert.doesNotMatch(patch.toString(), /receipt.json|staged/);
    const checkout = join(f.temp, "checkout");
    f.git("clone", "-q", "--local", ".", checkout);
    f.git("-C", checkout, "apply", "--index", "--whitespace=nowarn", output);
    const read = name => readFileSync(join(checkout, name), "utf8");
    assert.equal(read("a"), "final\n");
    assert.equal(statSync(join(checkout, "a")).mode & 0o100, 0o100);
    assert.equal(read(odd), "one\r\ntwo\r\n");
    assert.equal(read(":new"), "literal");
    assert.equal(read("blank"), "");
    assert.equal(readlinkSync(join(checkout, "link")), "a");
    assert.ok(!existsSync(join(checkout, "b")));
  });
}

test("export refuses stale or empty work and leaves existing files alone", t => {
  const f = fixture(t);
  const out = f.path("../out");
  f.seal();
  f.fail(/empty patch/, "export", "--out", out);
  f.write("new", "candidate");
  f.fail(/new untracked/, "export", "--out", out);
  assert.ok(!existsSync(out));
  f.seal();
  f.fail(/unsafe patch destination/, "export", "--out", ".git/file");
  writeFileSync(out + ".sha256", "old");
  f.fail(/EEXIST/, "export", "--out", out);
  assert.ok(!existsSync(out));
  assert.equal(readFileSync(out + ".sha256", "utf8"), "old");
  writeFileSync(out, "keep");
  f.fail(/EEXIST/, "export", "--out", out);
  assert.equal(readFileSync(out, "utf8"), "keep");
});

test("Git worktrees work from the root, but subdirectory invocation cannot seal a partial view", t => {
  const f = fixture(t);
  f.git("worktree", "add", "--detach", "-q", "../linked");
  const cwd = f.path("../linked");
  const run = args => execFileSync(process.execPath, [cli, ...args], { cwd, env: f.env, stdio: "pipe" });
  writeFileSync(join(cwd, "a"), "worktree");
  run(["test", "--", "true"]);
  run(["verify"]);
  run(["export", "--out", "../linked.patch"]);
  mkdirSync(f.path("subdir"));
  for (const dir of ["subdir", ".git"]) {
    const p = spawnSync(process.execPath, [cli, "test", "--", "true"], { cwd: f.path(dir), env: f.env });
    assert.equal(p.status, 1);
    assert.match(p.stderr.toString(), /repository root/);
    assert.ok(!existsSync(f.path(dir + "/.synrex-seal")));
  }
});

test("a second test cannot start a command or replace a live writer's receipt", t => {
  const f = fixture(t);
  f.seal();
  const outer = f.run("test", "--", process.execPath, "-e", `
    const { spawnSync } = require("node:child_process");
    const fs = require("node:fs");
    const run = args => spawnSync(process.execPath, [process.argv[1], ...args],
      {encoding:"utf8",timeout:5000});
    const before = fs.readFileSync("${result}", "utf8");
    const test = run(["test","--",process.execPath,"-e","require('node:fs').writeFileSync('../ran', '')"]);
    const verify = run(["verify"]);
    fs.writeFileSync("../results",JSON.stringify([test.status, test.stderr, verify.status,
      before === fs.readFileSync("${result}", "utf8")]));
  `, cli);
  const [status, error, verify, intact] = JSON.parse(readFileSync(join(f.temp, "results")));
  assert.equal(status, 1);
  assert.match(error, /test already running/);
  assert.equal(verify, 1);
  assert.ok(intact);
  assert.ok(!existsSync(join(f.temp, "ran")));
  assert.equal(outer.status, 0, outer.stderr);
  f.ok("verify");
});

test("only a dead writer's lock is recoverable, unknown state is preserved", t => {
  const f = fixture(t);
  const lock = f.path(".synrex-seal/test.lock");
  const dead = f.run("--help");
  assert.equal(dead.status, 0);
  mkdirSync(join(lock, dead.pid + "-12345678-1234-4321-8321-123456789abc"), { recursive: true });
  f.write(result, '{"pending":"expired"}');
  f.fail(/incomplete receipt/, "verify");
  f.seal();
  f.ok("verify");
  assert.ok(!existsSync(lock));
  symlinkSync(f.temp, lock);
  f.fail(/unsafe test lock/, "test", "--", "true");
  assert.equal(readlinkSync(lock), f.temp);
  rmSync(lock);
  mkdirSync(lock);
  f.write(".synrex-seal/test.lock/foreign", "keep");
  f.fail(/unsafe test lock/, "test", "--", "true");
  assert.equal(readFileSync(join(lock, "foreign"), "utf8"), "keep");
});

test("the test child sees the same repository and index as the snapshot", t => {
  const f = fixture(t);
  f.env.GIT_DIR = join(f.temp, "missing");
  f.env.GIT_INDEX_FILE = join(f.temp, "missing-index");
  f.ok("test", "--", "git", "ls-files", "--error-unmatch", "a");
  f.ok("verify");
});

test("receipt decoding cannot silently replace an invalid byte with a valid filename", t => {
  const f = fixture(t);
  f.write("replacement-\ufffd", "ok");
  f.seal();
  const original = readFileSync(f.path(result));
  const i = original.indexOf(Buffer.from("\ufffd"));
  assert.ok(i > 0);
  f.write(result, Buffer.concat([original.subarray(0, i), Buffer.of(255), original.subarray(i + 3)]));
  f.fail(/utf-8/i, "verify");
});

test("a missing tracked index must not reclassify the entire baseline as untracked", t => {
  const f = fixture(t);
  rmSync(f.path(".git/index"));
  f.fail(/missing Git index/, "test", "--", "true");
  assert.ok(!existsSync(f.path(".git/index")));
});

test("export preserves filesystem parent semantics, refuses directories and controls", t => {
  const f = fixture(t);
  f.write("a", "edit\n");
  f.seal();
  for (const dest of ["../trailing/", "../dot/.", "../tab\tfile", "../esc\u001bfile", "../ctrl\u007ffile"]) {
    f.fail(/unsafe patch destination/, "export", "--out", dest);
    assert.ok(!existsSync(f.path(dest)));
  }
  const target = join(f.temp, "physical");
  mkdirSync(join(target, "child"), { recursive: true });
  symlinkSync(join(target, "child"), join(f.temp, "alias"));
  f.ok("export", "--out", "..//alias/../out.patch");
  assert.ok(existsSync(join(target, "out.patch")));
  assert.ok(!existsSync(join(f.temp, "out.patch")));
  f.fail(/EEXIST/, "export", "--out", join(target, "out.patch"));
  f.ok("verify");
});

test("patch write errors never leave a partial public patch or checksum", t => {
  const f = fixture(t);
  f.write("a", "edit\n");
  f.seal();
  const initial = f.path("../delivery.patch");
  for (const ext of ["", ".sha256"]) {
    const shim = join(f.temp, "fault.cjs");
    writeFileSync(shim, `
      const fs = require("node:fs");
      const original = fs.writeFileSync;
      fs.writeFileSync = (path, data, ...args) => {
        if (String(path).endsWith(".sha256") === ${Boolean(ext)}) {
          original(path, data.slice(0, 2), ...args);
          throw Error("incomplete write");
        }
        return original(path, data, ...args);
      };
      require("node:module").syncBuiltinESMExports();
    `);
    const p = spawnSync(process.execPath, ["--require", shim, cli, "export", "--out", initial],
      { cwd: f.cwd, env: f.env, encoding: "utf8" });
    assert.equal(p.status, 1);
    assert.match(p.stderr, /incomplete write/);
    assert.ok(!existsSync(initial));
    assert.ok(!existsSync(initial + ".sha256"));
  }
  f.ok("export", "--out", initial);
});

test("exports keep Git metadata separate even with an external Git directory", t => {
  const f = fixture(t);
  const gitDir = join(f.temp, "metadata");
  f.git("init", "-q", "--separate-git-dir=" + gitDir);
  f.write("a", "changed");
  f.seal();
  f.fail(/unsafe patch destination/, "export", "--out", join(gitDir, "new-file"));
  assert.ok(!existsSync(join(gitDir, "new-file")));
  f.ok("export", "--out", "../normal.patch");
});

test("the patch sidecar always works as a checksum manifest", t => {
  const f = fixture(t);
  f.write("a", "changed");
  f.seal();
  f.ok("export", "--out", "../-");
  const expected = hash(readFileSync(join(f.temp, "-")));
  assert.equal(readFileSync(join(f.temp, "-.sha256"), "utf8"), expected + "  ./-\n");
});

test("verify rechecks the receipt after sampling the workspace", t => {
  const f = fixture(t);
  f.seal();
  const shim = join(f.temp, "receipt.cjs");
  writeFileSync(shim, `
    const fs = require("node:fs");
    const original = fs.readFileSync;
    fs.readFileSync = (file, ...args) => {
      const bytes = original(file, ...args);
      if (String(file).endsWith("/${result}")) fs.writeFileSync(file, '{"pending":"changed"}');
      return bytes;
    };
    require("node:module").syncBuiltinESMExports();
  `);
  const p = spawnSync(process.execPath, ["--require", shim, cli, "verify"],
    { cwd: f.cwd, env: f.env, encoding: "utf8" });
  assert.equal(p.status, 1, p.stdout);
  assert.match(p.stderr, /incomplete receipt/);
});

test("an invalid byte in the physical output parent cannot select its UTF-8 lookalike", t => {
  const f = fixture(t);
  f.write("a", "changed");
  f.seal();
  const raw = Buffer.concat([Buffer.from(f.temp + "/"), Buffer.of(255)]);
  const other = join(f.temp, "\ufffd");
  mkdirSync(raw);
  mkdirSync(other);
  symlinkSync(raw, join(f.temp, "alias"));
  f.fail(/utf-8/i, "export", "--out", "../alias/patch");
  assert.ok(!existsSync(join(other, "patch")));
});
