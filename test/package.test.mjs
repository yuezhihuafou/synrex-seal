import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("offline npm pack includes runtime and local documentation links but no stale builds", t => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const cwd = mkdtempSync(join(tmpdir(), "pack-check-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const input = [
    "package.json", "LICENSE", "README.md", "README.zh-CN.md", "src", "dist",
    "NOTICE", "integrations", "launch/evidence/redteam.txt"
  ];
  for (const file of input) {
    cpSync(join(root, file), join(cwd, file), { recursive: true });
  }
  const extras = ["dist/obsolete.js", "dist/debug.log", "dist/release.tgz", "integrations/notes.tmp"];
  for (const extra of extras) writeFileSync(join(cwd, extra), "unreleased");
  const [pack] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts", "--offline"],
    { cwd, encoding: "utf8" }));
  const files = new Set(pack.files.map(f => f.path));
  const required = ["README.md", "README.zh-CN.md", "LICENSE", "dist/cli.js"];
  for (const name of readdirSync(join(root, "src"))) {
    if (name.endsWith(".ts")) required.push("dist/" + name.replace(/\.ts$/, ".js"));
  }
  for (const path of files) {
    if (!path.endsWith(".md")) continue;
    const doc = readFileSync(join(cwd, path), "utf8");
    for (const [, link] of doc.matchAll(/\]\(([^)#:]*)\)/g)) {
      required.push(posix.join(posix.dirname(path), link));
    }
  }
  assert.deepEqual({
    missing: [...new Set(required.filter(path => !files.has(path)))],
    unexpected: extras.filter(path => files.has(path)),
  }, { missing: [], unexpected: [] });
});
