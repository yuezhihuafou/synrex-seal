import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { baseline, decode, digest, git, gitPath, records, sha256 } from "./git.ts";

export const receiptPath = ".synrex-seal/receipt.json";
const caches = new Set([".git", "node_modules", ".venv", "dist", "build"]);
const excluded = (name: string) => name.split("/").slice(0, -1).some(part => caches.has(part));
const maxFiles = 4096, maxBytes = 32 * 1024 * 1024, maxChange = 128 * 1024;

interface Entry {
  path: string;
  kind: "tracked" | "untracked" | "ignored";
  mode: number;
  bytes: number;
  sha256: string;
}
export interface State {
  baselineSha: string;
  indexSha256: string;
  files: Entry[];
}

interface Blob {
  mode: string;
  oid: string;
}
export interface Snapshot {
  state: State;
  changes: Map<string, (Blob & { data: Buffer }) | null>;
  violation?: string;
}

function inventory(root: string, sha: string) {
  const tree = new Map<string, Blob>();
  const index = new Map<string, string>();
  for (const raw of records(git(root, ["ls-tree", "-rz", sha]))) {
    const [meta, path] = splitRecord(raw);
    if (excluded(path)) continue;
    const [mode, type, oid] = meta.split(" ");
    if (type !== "blob") throw Error(`unsupported tracked entry: ${JSON.stringify(path)}`);
    tree.set(path, { mode, oid });
  }
  // Git treats a lost index as empty and silently reclassifies tracked files.
  const stat = lstatSync(gitPath(root, "--git-path", "index"), { throwIfNoEntry: false });
  if (tree.size && !stat) throw Error("missing Git index");
  if (stat && !stat.isFile()) throw Error("unsafe Git index");
  for (const raw of records(git(root, ["ls-files", "--stage", "-v", "-z"]))) {
    const [meta, path] = splitRecord(raw);
    if (excluded(path)) continue;
    if (!/^H (100644|100755|120000) [0-9a-f]+ 0$/.test(meta)) {
      throw Error(`unsupported index flags, conflict or submodule: ${JSON.stringify(path)}`);
    }
    index.set(path, meta);
  }
  if (tree.has(receiptPath) || index.has(receiptPath)) throw Error("reserved receipt path is tracked");
  // An intent-to-add empty file and a staged empty file have identical ls-files entries.
  const staged = records(git(root, ["diff", "--cached", "--numstat", "--ita-invisible-in-index",
    "--no-renames", "--no-ext-diff", "--no-textconv", "-z", sha, "--"]))
    .map(row => {
      const [added, tail] = splitRecord(row);
      const [removed, path] = splitRecord(tail);
      return { added, removed, path };
    }).filter(row => !excluded(row.path));
  return { tree, index, staged };
}

function splitRecord(raw: string) {
  const tab = raw.indexOf("\t");
  if (tab < 0) throw Error("invalid Git file record");
  return [raw.slice(0, tab), raw.slice(tab + 1)];
}

// Walk the filesystem independently of Git's stat cache and ignore rules.
function paths(root: string): string[] {
  const names: string[] = [];
  function walk(prefix: string) {
    for (const raw of readdirSync(join(root, prefix), { encoding: "buffer" })) {
      const name = decode(raw);
      const path = prefix + name;
      if (path === ".git" || path === receiptPath) continue;
      if (name === ".git") throw Error(`nested Git repository: ${JSON.stringify(path)}`);
      const stat = lstatSync(join(root, path));
      if (stat.isDirectory()) {
        if (!caches.has(name)) walk(path + "/");
      } else {
        if (!stat.isFile() && !stat.isSymbolicLink()) throw Error(`unsupported file: ${JSON.stringify(path)}`);
        names.push(path);
        if (names.length > maxFiles) throw Error(`snapshot file limit exceeded (${maxFiles})`);
      }
    }
  }
  walk("");
  return names.sort();
}

export function snapshot(root: string): Snapshot {
  const baselineSha = baseline(root);
  const { tree, index, staged } = inventory(root, baselineSha);
  const names = paths(root);
  // Prefix filenames so a leading colon cannot be interpreted as pathspec magic.
  const others = names.filter(name => !index.has(name)).map(name => "./" + name);
  const ignored = new Set(others.length ? records(git(root, ["check-ignore", "--no-index", "--stdin", "-z"],
    { input: others.join("\0") + "\0", allowNoMatch: true })).map(name => name.replace(/^\.\//, "")) : []);

  const files: Entry[] = [];
  const changes: Snapshot["changes"] = new Map();
  let total = 0;
  let violation: string | undefined;
  for (const path of names) {
    const full = join(root, path);
    const stat = lstatSync(full);
    const kind = index.has(path) ? "tracked" : ignored.has(path) ? "ignored" : "untracked";
    const label = `${kind} ${JSON.stringify(path)}`;
    if (!stat.isFile() && !stat.isSymbolicLink()) throw Error(`unsupported file: ${label}`);
    total += stat.size;
    if (total > maxBytes) throw Error(`snapshot byte limit exceeded (${maxBytes}): ${label}`);
    const data = stat.isSymbolicLink() ? readlinkSync(full, { encoding: "buffer" }) : readFileSync(full);
    if (data.length !== stat.size) throw Error(`size changed while reading ${label}`);
    files.push({ path, kind, mode: stat.mode, bytes: data.length, sha256: sha256(data) });

    // Only use the repository's object format for Git interoperability.
    const oid = createHash(baselineSha.length === 40 ? "sha1" : "sha256")
      .update(`blob ${data.length}\0`).update(data).digest("hex");
    const mode = stat.isSymbolicLink() ? "120000" : stat.mode & 0o100 ? "100755" : "100644";
    const base = tree.get(path);
    tree.delete(path);
    if (kind === "ignored") violation ??= `ignored input: ${JSON.stringify(path)}`;
    if (stat.isSymbolicLink() && kind !== "tracked") violation ??= `unsupported symlink: ${label}`;
    if (base?.oid !== oid || base.mode !== mode) {
      if (data.includes(0)) violation ??= `binary input: ${label}`;
      if (data.length > maxChange) violation ??= `oversize input (${data.length} > ${maxChange} bytes): ${label}`;
      changes.set(path, { mode, oid, data });
    }
  }
  for (const path of tree.keys()) changes.set(path, null);
  const binary = staged.find(row => row.added === "-" || row.removed === "-");
  if (binary) violation ??= `binary staged diff: ${JSON.stringify(binary.path)}`;
  const indexSha256 = digest([[...index], staged.map(row => row.path)]);
  if (baseline(root) !== baselineSha) throw Error("baselineSha changed while sampling");
  return { state: { baselineSha, indexSha256, files }, changes, violation };
}

export function compare(expected: State, current: Snapshot) {
  const actual = current.state;
  if (expected.baselineSha !== actual.baselineSha) {
    throw Error(`baselineSha changed: ${expected.baselineSha} -> ${actual.baselineSha}`);
  }
  if (current.violation) throw Error(current.violation);
  const prior = new Map(expected.files.map(file => [file.path, file]));
  for (const file of actual.files) {
    const before = prior.get(file.path);
    const label = `${file.kind} ${JSON.stringify(file.path)}`;
    if (!before) throw Error(`new ${label}`);
    if (before.kind !== file.kind) throw Error(`${label} was ${before.kind}`);
    if (before.sha256 !== file.sha256) throw Error(`${label} content changed`);
    if (before.mode !== file.mode) throw Error(`${label} mode changed`);
    prior.delete(file.path);
  }
  for (const file of prior.values()) throw Error(`${file.kind} ${JSON.stringify(file.path)} deleted`);
  if (expected.indexSha256 !== actual.indexSha256) throw Error("Git index changed");
  if (digest(expected) !== digest(actual)) throw Error("workspace fingerprint changed");
}
