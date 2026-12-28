#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { readReceipt } from "../../dist/seal.js";

const cli = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const root = process.cwd();
const tools = [
  ["seal_status", "Inspect the local receipt without verifying the current checkout."],
  ["seal_verify", "Compare this checkout with the last passing test receipt."],
  ["seal_export", "Verify and write a patch and checksum to a fresh private temporary directory."],
].map(([name, description]) => ({
  name, description, inputSchema: { type: "object", properties: {}, additionalProperties: false },
}));

function run(name) {
  if (name === "seal_status") {
    try {
      const { baselineSha, fingerprint, passed, test } = readReceipt(root);
      if (typeof baselineSha !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(baselineSha) ||
          (test.exitCode !== null && !Number.isSafeInteger(test.exitCode))) throw Error("Invalid receipt");
      return { present: true, verified: false, baselineSha, fingerprint, passed, exitCode: test.exitCode };
    } catch (error) {
      if (error.message.startsWith("missing receipt")) return { present: false, verified: false };
      throw error;
    }
  }
  const invoke = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: root, stdio: "ignore" });
  if (name === "seal_verify") {
    invoke("verify");
    return { verified: true };
  }
  if (name !== "seal_export") throw Error("Unknown tool");
  const base = realpathSync(tmpdir());
  const dir = relative(root, base);
  if (dir !== ".." && !dir.startsWith(".." + sep)) throw Error("Temporary root inside checkout");
  const folder = mkdtempSync(join(base, "synrex-seal-"));
  const patch = join(folder, "delivery.patch");
  try {
    invoke("export", "--out", patch);
    return { patch, checksum: patch + ".sha256" };
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

const serverInfo = { name: "synrex-seal", version: "0.1.0" };
const capabilities = { tools: {} };
const modern = "2026-07-28";
const legacy = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const supported = [modern, ...legacy];
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
let initialized = false;

function dispatch(request) {
  const { id, method, params = {} } = request ?? {};
  const validId = typeof id === "string" || Number.isSafeInteger(id);
  const reply = { jsonrpc: "2.0", id: validId ? id : null };
  const fail = (code, message, data) => ({ ...reply, error: { code, message, data } });
  if (request?.jsonrpc !== "2.0" || typeof method !== "string" || (id !== undefined && !validId))
    return fail(-32600, "Invalid request");
  if (!validId) return; // Notifications must never invoke a tool or emit a response.
  if (!object(params)) return fail(-32602, "Invalid parameters");
  const version = params._meta?.["io.modelcontextprotocol/protocolVersion"];
  if (version !== undefined && version !== modern)
    return fail(-32022, "Unsupported protocol version", { supported, requested: version });
  const ok = data => ({
    ...reply,
    result: version === modern
      ? { resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo }, ...data }
      : data,
  });
  if (method === "ping") return ok({});
  if (method === "initialize") {
    initialized = true;
    const protocolVersion = legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0];
    return ok({ protocolVersion, capabilities, serverInfo });
  }
  if (version === modern && method === "server/discover") return ok({ supportedVersions: supported, capabilities });
  if (!version && !initialized) return fail(-32600, "Initialize first");
  if (method === "tools/list") return ok({ tools });
  if (method !== "tools/call") return fail(-32601, "Method not found");
  const { name, arguments: args = {} } = params;
  if (!tools.some(tool => tool.name === name)) return fail(-32602, "Unknown tool");
  if (!object(args) || Object.keys(args).length ||
      Object.keys(params).some(key => !["name", "arguments", "_meta"].includes(key)))
    return fail(-32602, "This tool accepts no arguments");
  try {
    return ok({ content: [{ type: "text", text: JSON.stringify(run(name)) }], isError: false });
  } catch {
    // Workspace paths and test output are untrusted agent input.
    const text = name + " failed. Inspect the receipt and run synrex-seal verify locally for diagnostics.";
    return ok({ content: [{ type: "text", text }], isError: true });
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n");
    continue;
  }
  const response = dispatch(request);
  if (response) process.stdout.write(JSON.stringify(response) + "\n");
}
