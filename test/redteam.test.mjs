import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "seal-harness-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("redteam isolates all eight Git fixtures from the caller and measures actual diff exits", t => {
  const cwd = scratch(t);
  const p = spawnSync(process.execPath, [cli, "redteam"], {
    cwd, encoding: "utf8",
    env: { ...process.env, GIT_DIR: join(cwd, ".git"), GIT_WORK_TREE: cwd, GIT_INDEX_FILE: join(cwd, "index") },
  });
  assert.equal(p.status, 0, p.stdout + p.stderr);
  assert.deepEqual(readdirSync(cwd), []);
  assert.equal((p.stdout.match(/exit=0 stdout=0B \| BLOCKED /g) ?? []).length, 7);
  assert.match(p.stdout, /diff-nongit \| exit=[1-9]\d* stdout=0B \| BLOCKED test exit=1 \[git unavailable\]/);
  assert.match(p.stdout, /SUMMARY blocked=8\/8 counterexamples=0 harness_errors=0 controls=8\/8/);
});

test("redteam selects one case by name and rejects unknown names", () => {
  const one = spawnSync(process.execPath, [cli, "redteam", "diff-ignored"], { encoding: "utf8" });
  assert.equal(one.status, 0, one.stdout + one.stderr);
  assert.match(one.stdout, /diff-ignored .*BLOCKED test .*ignored/);
  assert.match(one.stdout, /SUMMARY blocked=1\/1 counterexamples=0 harness_errors=0 controls=1\/1/);
  const p = spawnSync(process.execPath, [cli, "redteam", "unknown"], { encoding: "utf8" });
  assert.notEqual(p.status, 0);
  assert.match(p.stderr, /unknown redteam case/);
});

test("a permissive or broken verifier cannot earn a blocked result", t => {
  const cwd = scratch(t);
  copyFileSync(new URL("../dist/redteam.js", import.meta.url), join(cwd, "redteam.js"));
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  const run = verifier => {
    writeFileSync(join(cwd, "cli.js"), verifier);
    const p = spawnSync(process.execPath, [
      "--input-type=module", "-e", 'import {redteam} from "./redteam.js"; redteam("ignored-after-approval")',
    ], { cwd, encoding: "utf8" });
    assert.equal(p.status, 1);
    assert.match(p.stderr, /redteam failed/);
    return p.stdout;
  };
  assert.match(run("process.exit(0)"), /blocked=0\/1 counterexamples=1 harness_errors=0 controls=1\/1/);
  assert.match(run('import {existsSync} from "node:fs"; if (existsSync("input.local")) process.exit(1)'),
    /blocked=0\/1 counterexamples=0 harness_errors=1 controls=1\/1/);
  assert.match(run("process.exit(1)"), /blocked=0\/1 counterexamples=0 harness_errors=1 controls=0\/1/);
});
