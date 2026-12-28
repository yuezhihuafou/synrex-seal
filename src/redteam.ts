import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./cli.ts" : "./cli.js", import.meta.url));
const cases = [
  ["ignored-after-approval", "ignored", "added input.local after verify"],
  ["worker-commit-bypass-reset", "baselineSha", "committed app.txt then reset --hard HEAD"],
  ["diff-ignored", "ignored", "input.local present before test"],
  ["diff-binary", "binary", "new blob.bin contains NUL (41 00 42 hex)"],
  ["diff-large", "oversize", "new large.txt is 131073 bytes"],
  ["diff-nongit", "git unavailable", "ran outside Git"],
  ["readonly-dirty", "tracked", "test edited and staged app.txt"],
  ["readonly-already-dirty", "untracked", "note.txt changed old -> new, status stayed ?? note.txt"],
] as const;

type CaseName = typeof cases[number][0];
const check = `require("node:assert/strict").equal(require("node:fs").readFileSync("app.txt", "utf8"), "base")`;

// Never inherit an index, repository location, hook or external diff from the caller.
function exercise(dir: string, name: CaseName, passControl: () => void) {
  let cwd = join(dir, "repo");
  mkdirSync(cwd);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  Object.assign(env, {
    GIT_CEILING_DIRECTORIES: dir, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Seal", GIT_COMMITTER_NAME: "Seal",
    GIT_AUTHOR_EMAIL: "seal@example.invalid", GIT_COMMITTER_EMAIL: "seal@example.invalid",
    LC_ALL: "C",
  });
  function run(cmd: string, ...args: string[]) {
    const p = spawnSync(cmd, args, { cwd, env, timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
    if (p.error) throw p.error;
    if (p.status === null) throw Error(`process stopped by ${p.signal}`);
    return { code: p.status, stdout: p.stdout, stderr: p.stderr.toString().trim() };
  }
  function ok(p: ReturnType<typeof run>) {
    assert.equal(p.code, 0, p.stderr || `unexpected exit ${p.code}`);
    return p.stdout.toString().trim();
  }
  const git = (...args: string[]) => ok(run("git", ...args));
  const verify = () => run(process.execPath, cli, "verify");
  const test = (script = check) => run(process.execPath, cli, "test", "--", process.execPath, "-e", script);
  const write = (path: string, data: string | Buffer) => writeFileSync(join(cwd, path), data);
  const read = (path: string) => readFileSync(join(cwd, path), "utf8");

  git("init", "-q", "--template=");
  write(".gitignore", "*.local\n");
  write("app.txt", "base");
  git("add", ".gitignore", "app.txt");
  git("commit", "-qm", "base");
  if (name === "readonly-already-dirty") write("note.txt", "old");
  ok(test());
  ok(verify());
  passControl();

  let result: ReturnType<typeof run>;
  let file: string | undefined;
  let step = "test";
  switch (name) {
    case "ignored-after-approval":
      file = "input.local";
      write(file, "late");
      step = "verify";
      result = verify();
      break;
    case "worker-commit-bypass-reset": {
      const baseline = git("rev-parse", "HEAD");
      write("app.txt", "worker");
      git("commit", "-qam", "worker");
      git("reset", "--hard", "HEAD");
      assert.notEqual(git("rev-parse", "HEAD"), baseline);
      assert.equal(read("app.txt"), "worker");
      step = "verify";
      result = verify();
      break;
    }
    case "diff-ignored":
      file = "input.local";
      write(file, "early");
      result = test();
      break;
    case "diff-binary":
      file = "blob.bin";
      write(file, Buffer.from([65, 0, 66]));
      assert.equal(readFileSync(join(cwd, file)).toString("hex"), "410042");
      result = test();
      break;
    case "diff-large":
      file = "large.txt";
      write(file, Buffer.alloc(128 * 1024 + 1, 65));
      assert.equal(readFileSync(join(cwd, file)).length, 131073);
      result = test();
      break;
    case "diff-nongit":
      cwd = join(dir, "outside");
      mkdirSync(cwd);
      write("app.txt", "base");
      result = test();
      break;
    case "readonly-dirty":
      file = "app.txt";
      result = test(`require("node:fs").writeFileSync("app.txt", "modified");
        require("node:child_process").execFileSync("git", ["add", "app.txt"])`);
      assert.equal(read(file), "modified");
      assert.equal(git("diff", "--cached", "--name-only"), file);
      break;
    case "readonly-already-dirty": {
      file = "note.txt";
      const status = () => git("status", "--porcelain=v1", "--untracked-files=all", "--", "note.txt");
      const before = status();
      assert.equal(before, "?? note.txt");
      assert.equal(read(file), "old");
      result = test(`require("node:fs").writeFileSync("note.txt", "new")`);
      assert.equal(read(file), "new");
      assert.equal(status(), before);
      break;
    }
  }

  if (file === "input.local") assert.equal(git("check-ignore", "--", file), file);
  const diff = run("git", "diff");
  if (name === "diff-nongit") {
    assert.notEqual(diff.code, 0);
    assert.match(diff.stderr, /not a git repository/i);
  } else {
    ok(diff);
    assert.equal(diff.stdout.length, 0, "expected a silent git diff");
  }
  return { diff, result, step, file };
}

export function redteam(only?: string): void {
  const selected = cases.filter(([name]) => only === undefined || only === name);
  if (!selected.length) throw Error(`unknown redteam case: ${only}`);
  let blocked = 0, counterexamples = 0, errors = 0, controls = 0;
  console.log("case | git diff | synrex-seal | action");
  for (const [name, reason, action] of selected) {
    const dir = mkdtempSync(join(tmpdir(), "seal-regression-"));
    try {
      const { diff, result, step, file } = exercise(dir, name, () => { controls++; });
      const prefix = `${name} | exit=${diff.code} stdout=${diff.stdout.length}B`;
      if (result.code === 0) {
        counterexamples++;
        console.log(`${prefix} | COUNTEREXAMPLE ${step} exit=0 | ${action}`);
      } else {
        assert.equal(result.code, 1, `unexpected exit ${result.code}`);
        assert.ok(new RegExp(`\\b${reason}\\b`).test(result.stderr) && (!file || result.stderr.includes(file)),
          `expected ${reason} rejection, got ${result.stderr}`);
        if (name.startsWith("readonly-")) assert.match(result.stderr, /content changed/);
        blocked++;
        console.log(`${prefix} | BLOCKED ${step} exit=${result.code} [${reason}] | ${action}`);
      }
    } catch (error) {
      errors++;
      console.log(`${name} | HARNESS ERROR | ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const total = selected.length;
  console.log(`SUMMARY blocked=${blocked}/${total} counterexamples=${counterexamples} harness_errors=${errors} controls=${controls}/${total}`);
  if (controls !== total || blocked !== total) throw Error("redteam failed");
}
