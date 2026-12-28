import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const archive = resolve("dist", `${pkg.name}-${pkg.version}.tgz`);
const temp = mkdtempSync(join(tmpdir(), "seal-package-"));
const root = join(temp, "checkout");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|npm_)/i.test(key)));
Object.assign(env, {
  GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: temp,
  GIT_AUTHOR_NAME: "Seal", GIT_COMMITTER_NAME: "Seal",
  GIT_AUTHOR_EMAIL: "seal@example.invalid", GIT_COMMITTER_EMAIL: "seal@example.invalid",
  npm_config_offline: "true", npm_config_cache: join(temp, "npm-cache"),
  npm_config_audit: "false", npm_config_fund: "false", npm_config_update_notifier: "false",
});

function run(cmd, args, cwd = root, expected = 0) {
  const p = spawnSync(cmd, args, { cwd, env, encoding: "utf8", stdio: "pipe" });
  if (p.error) throw p.error;
  assert.equal(p.status, expected, p.stdout + p.stderr);
  if (cmd === "git" && args[0] === "diff") assert.equal(Buffer.byteLength(p.stdout), 0);
  return (expected === 0 ? p.stdout : p.stderr).trim();
}

try {
  mkdirSync(root);
  console.log("Offline npx from the release tarball");
  const redteam = run("npx", ["--offline", "--yes", "--package=" + archive, "synrex-seal", "redteam"]);
  assert.equal(redteam, readFileSync("launch/evidence/redteam.txt", "utf8").trim());
  console.log(redteam);
  run("npm", ["install", "--offline", "--ignore-scripts", "--no-save", "--prefix", temp, archive], temp);
  env.PATH = join(temp, "node_modules/.bin") + ":" + env.PATH;
  run("git", ["init", "-q", "--template="]);
  const write = (file, data) => writeFileSync(join(root, file), data);
  write(".gitignore", "*.local\n");
  write("check.cjs", `require("node:assert/strict").equal(require("node:fs").readFileSync("message.txt","utf8"),"ready\\n");\n`);
  run("git", ["add", "."]);
  run("git", ["commit", "-qm", "base"]);
  write("message.txt", "ready\n");

  function cli(command, expected = 0) {
    console.log("$ synrex-seal " + command);
    const log = run("synrex-seal", command.split(" "), root, expected);
    console.log(log);
    console.log("exit=" + expected);
    return log;
  }
  cli("test -- node check.cjs");
  cli("verify");
  cli("export --out ../delivery.patch");
  console.log("$ (cd .. && sha256sum -c delivery.patch.sha256)");
  console.log(run("sha256sum", ["-c", "delivery.patch.sha256"], temp));
  assert.match(readFileSync(join(temp, "delivery.patch"), "utf8"), /\+ready/);
  console.log("$ printf late > input.local");
  write("input.local", "late");
  console.log("$ git diff");
  const diff = run("git", ["diff"]);
  assert.equal(diff, "");
  console.log("exit=0 stdout=0B");
  assert.match(cli("verify", 1), /ignored input: "input.local"/);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
