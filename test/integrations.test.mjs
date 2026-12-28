import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const cli = join(project, "dist/cli.js");
const server = join(project, "integrations/mcp/server.mjs");
const text = path => readFileSync(path, "utf8");

function checkout(t) {
  const base = mkdtempSync(join(tmpdir(), "seal-adapters-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, "candidate repo");
  mkdirSync(root);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|npm_|NODE_TEST_CONTEXT)/i.test(key)));
  Object.assign(env, {
    TMPDIR: base, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1",
    npm_config_offline: "true", npm_config_audit: "false", npm_config_fund: "false",
    npm_config_cache: join(base, "cache"),
  });
  function run(cmd, args, options) {
    return execFileSync(cmd, args, { cwd: root, env, encoding: "utf8", stdio: "pipe", ...options }).trim();
  }
  const git = (...args) => run("git", args);
  function commit() {
    git("add", ".");
    git("-c", "user.name=Seal", "-c", "user.email=seal@example.invalid", "commit", "-qm", "fixture");
    env.GITHUB_SHA = git("rev-parse", "HEAD");
  }
  git("init", "-q", "--template=");
  writeFileSync(join(root, "input"), "one\n");
  function rpc(messages, options) {
    const input = messages.map(m => typeof m === "string" ? m : JSON.stringify({ jsonrpc: "2.0", ...m })).join("\n") + "\n";
    return run(process.execPath, [server], { input, ...options }).split("\n").map(line => JSON.parse(line));
  }
  return { base, root, env, run, commit, rpc };
}

const init = { id: 0, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "fixture", version: "1" } } };
const ready = { method: "notifications/initialized" };
const call = (name, id = 1, args = {}) => ({ id, method: "tools/call", params: { name, arguments: args } });
function result(response) {
  assert.equal(response.result.isError, false, response.result.content[0].text);
  return JSON.parse(response.result.content[0].text);
}

test("MCP limits discovery and calls to three tools, with no path or command overrides", t => {
  const { rpc, base, commit } = checkout(t);
  commit();
  const output = rpc([
    "{", init, ready, { id: 1, method: "tools/list" },
    call("seal_merge", 2), call("seal_test", 3), call("seal_export", 4, { out: "../outside" }),
    call("seal_verify", 5, { command: "other" }), call("seal_status", 6, { root: ".." }),
    { ...call("seal_export"), id: undefined }, call("seal_status", 7), call("seal_verify", 8),
  ]);
  assert.deepEqual(output.map(r => r.id), [null, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(output[0].error.code, -32700);
  assert.equal(output[1].result.protocolVersion, init.params.protocolVersion);
  assert.deepEqual(output[2].result.tools.map(tool => tool.name), ["seal_status", "seal_verify", "seal_export"]);
  for (const r of output.slice(3, 8)) assert.equal(r.error.code, -32602);
  assert.deepEqual(result(output[8]), { present: false, verified: false });
  assert.equal(output[9].result.isError, true);
  assert.deepEqual(readdirSync(base), ["candidate repo"]);
});

test("MCP accepts per-request version metadata and rejects unsupported versions", t => {
  const { rpc } = checkout(t);
  const key = "io.modelcontextprotocol/protocolVersion";
  const version = "2026-07-28";
  const params = { _meta: { [key]: version, "io.modelcontextprotocol/clientCapabilities": {} } };
  const [discover, list, unsupported] = rpc([
    { id: 1, method: "server/discover", params }, { id: 2, method: "tools/list", params },
    { id: 3, method: "tools/list", params: { _meta: { [key]: "unknown" } } },
  ]);
  assert.ok(discover.result.supportedVersions.includes(version));
  assert.equal(list.result.resultType, "complete");
  assert.equal(list.result.tools.length, 3);
  assert.equal(unsupported.error.code, -32022);
});

test("MCP distinguishes a recorded pass from current verification and exports only into fresh private directories", t => {
  const { base, root, env, run, commit, rpc } = checkout(t);
  commit();
  writeFileSync(join(root, "input"), "two\n");
  run(process.execPath, [cli, "test", "--", process.execPath, "-e", "process.exit(0)"]);
  const batch = [init, ready, call("seal_status"), call("seal_verify", 2), call("seal_export", 3)];
  const [, status, verify, first, second] = rpc([...batch, call("seal_export", 4)]);
  assert.equal(result(status).baselineSha, env.GITHUB_SHA);
  assert.equal(result(status).exitCode, 0);
  assert.equal(result(status).verified, false);
  assert.equal(result(verify).verified, true);
  const { patch, checksum } = result(first);
  assert.equal(dirname(dirname(patch)), base);
  assert.equal(statSync(dirname(patch)).mode & 0o777, 0o700);
  assert.notEqual(patch, result(second).patch);
  assert.match(text(patch), /\+two/);
  assert.ok(text(checksum).includes(createHash("sha256").update(readFileSync(patch)).digest("hex")));
  const [, refused] = rpc([init, ready, call("seal_export")], { env: { ...env, TMPDIR: root } });
  assert.equal(refused.result.isError, true);
  writeFileSync(join(root, "extra"), "new");
  const before = readdirSync(base);
  const [, stale, invalid, failed] = rpc(batch);
  assert.equal(result(stale).passed, true);
  assert.equal(invalid.result.isError, true);
  assert.equal(failed.result.isError, true);
  assert.deepEqual(readdirSync(base), before);
  const receipt = join(root, ".synrex-seal/receipt.json");
  const copy = join(base, "copy");
  writeFileSync(copy, text(receipt));
  rmSync(receipt);
  symlinkSync(copy, receipt);
  assert.equal(rpc([init, ready, call("seal_status")])[1].result.isError, true);
});

test("npm tarball runs the workflow shell steps, MCP, Skill and both Stop templates offline", t => {
  const { base, root, commit, run } = checkout(t);
  const archive = run("npm", ["pack", "--silent", "--ignore-scripts", "--pack-destination", base], { cwd: project });
  writeFileSync(join(root, "package.json"), JSON.stringify({
    name: "adapter-fixture", version: "1.0.0", scripts: { test: "node check.cjs" },
    devDependencies: { "synrex-seal": "file:../" + archive },
  }));
  writeFileSync(join(root, "check.cjs"), 'require("node:assert").ok(require("node:fs").existsSync("input"))');
  run("npm", ["install", "--package-lock-only", "--ignore-scripts"]);
  commit();
  const workflow = text(join(project, "integrations/github/synrex-seal.yml"));
  const steps = [...workflow.matchAll(/^      (?:- |  )run: (.+)(?:\n((?:          .+\n)+))?/gm)]
    .map(([, command, block]) => command === "|" ? block : command);
  assert.equal(steps.length, 3);
  for (const command of steps) run("sh", ["-ec", command]);
  const templates = join(root, "node_modules/synrex-seal/integrations");
  const input = [init, ready, call("seal_verify")].map(m => JSON.stringify({ jsonrpc: "2.0", ...m })).join("\n") + "\n";
  const response = run(process.execPath, [join(templates, "mcp/server.mjs")], { input });
  assert.deepEqual(result(JSON.parse(response.split("\n").at(-1))), { verified: true });
  const nested = join(root, "nested");
  mkdirSync(nested);
  const hooks = ["claude-code/settings.json", "codex/hooks.json"].map(path => {
    const { command } = JSON.parse(text(join(templates, path))).hooks.Stop[0].hooks[0];
    return active => JSON.parse(run("sh", ["-ec", command], {
      cwd: nested, input: JSON.stringify({ hook_event_name: "Stop", stop_hook_active: active }),
    }));
  });
  for (const hook of hooks) assert.deepEqual(hook(false), {});
  writeFileSync(join(root, "untrusted-name"), "changed");
  for (const hook of hooks) {
    const response = hook(false);
    assert.equal(response.decision, "block");
    assert.doesNotMatch(response.reason, /untrusted-name/);
    assert.match(hook(true).systemMessage, /unverified/);
  }
  assert.throws(() => run("sh", ["-ec", steps.at(-1)]));
  run("sh", ["-ec", steps[1]]);
  const skill = text(join(templates, "codex/synrex-seal/SKILL.md"));
  const example = skill.split("```sh\n")[1].split("```")[0];
  const [patch, checksum] = run("sh", ["-ec", example]).split("\n").slice(-2);
  assert.equal(checksum, patch + ".sha256");
  assert.match(text(patch), /untrusted-name/);
});

test("Stop rejects malformed flags and extra arguments even with passing evidence", t => {
  const { run, commit } = checkout(t);
  commit();
  run(process.execPath, [cli, "test", "--", "true"]);
  const stop = join(project, "integrations/stop.mjs");
  for (const [input, args] of [
    ["{", []], ["null", []], ['{"hook_event_name":"Other"}', []],
    ['{"hook_event_name":"Stop","stop_hook_active":"false"}', []],
    ['{"hook_event_name":"Stop","stop_hook_active":1}', []],
    ['{"hook_event_name":"Stop"}', ["--unknown"]],
  ]) {
    const reply = JSON.parse(run(process.execPath, [stop, ...args], { input }));
    assert.match(reply.systemMessage, /Invalid Stop event/);
  }
});

test("Stop templates resolve a nested checkout despite unrelated Git environment variables", t => {
  const { root, env, base, run, commit } = checkout(t);
  commit();
  mkdirSync(join(root, "node_modules"));
  symlinkSync(project, join(root, "node_modules/synrex-seal"));
  run(process.execPath, [cli, "test", "--", "true"]);
  const cwd = join(root, "sub dir");
  mkdirSync(cwd);
  for (const file of ["claude-code/settings.json", "codex/hooks.json"]) {
    const { command } = JSON.parse(text(join(project, "integrations", file))).hooks.Stop[0].hooks[0];
    const invoke = () => JSON.parse(run("sh", ["-ec", command], {
      cwd, env: { ...env, GIT_DIR: join(base, "missing") }, input: '{"hook_event_name":"Stop"}',
    }));
    assert.deepEqual(invoke(), {});
    writeFileSync(join(root, "input"), "drift");
    assert.equal(invoke().decision, "block");
    writeFileSync(join(root, "input"), "one\n");
  }
});
