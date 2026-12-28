import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

// Check release sources, evidence, ignored files and build output. Never print a matching value.
const patterns = {
  "personal path": /(?:\/(?:home|Users|root|mnt|private\/var\/folders)\/|[A-Z]:[\\/]Users[\\/])/i,
  "private IPv4": /\b(?:(?:10|127)\.\d{1,3}|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168)(?:\.\d{1,3}){2}\b/,
  "private IPv6": /(?:\b(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):[0-9a-f:]+|\[::1\])/i,
  "local host": /\b(?:local[h]ost|[a-z]{2,6}\d{1,3}\.intra|[\w-]+\.(?:internal|lan|corp|intranet))\b/i,
  "credential": /(?:\b(?:gh[pousr]_|github_pat_|npm_(?!config_)|xox[baprs]-|sk-(?:proj-)?|AKIA|ASIA)[\w-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:authorization|bearer|api[_-]?key|password|secret|token|_authToken)["']?\s*[:= ]\s*["']?[a-z0-9+_./=-]{12,}|https?:\/\/[^\s/]+:[^\s/]+@)/i,
};
if (process.env.SEAL_PRIVATE_PATTERN) {
  patterns["project-specific pattern"] = new RegExp(process.env.SEAL_PRIVATE_PATTERN, "i");
}

let files = 0, findings = 0;
function inspect(name, value) {
  for (const [kind, pattern] of Object.entries(patterns)) {
    if (pattern.test(value)) {
      findings++;
      console.error(`FAIL ${kind} in ${name}`);
    }
  }
}
function visit(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (root === "." && [".git", "node_modules"].includes(entry.name)) continue;
    const path = join(root, entry.name);
    inspect("filename", path);
    if (entry.isDirectory()) visit(path);
    else {
      if (!entry.isFile()) throw Error("unsupported entry in release");
      const archive = path.endsWith(".tgz");
      const data = archive ? gunzipSync(readFileSync(path)) : readFileSync(path);
      if (!archive && data.includes(0)) throw Error("unexpected binary file in release");
      inspect(path, new TextDecoder("utf-8", { fatal: true }).decode(data));
      files++;
    }
  }
}
visit(".");
if (!files) throw Error("empty release");
console.log(`privacy scan: files=${files} findings=${findings}`);
if (findings) process.exitCode = 1;
