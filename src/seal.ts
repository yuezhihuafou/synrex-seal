import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { baseline, checkoutEnv, decode, describe, digest, git } from "./git.ts";
import { compare, receiptPath, snapshot, type State } from "./snapshot.ts";

interface Receipt extends State {
  version: 1;
  fingerprint: string;
  test: { commandSha256: string; exitCode: number | null; signal: NodeJS.Signals | null };
  passed: boolean;
  reason?: string;
  receiptSha256: string;
}

function checkPath(root: string) {
  const dir = join(root, ".synrex-seal");
  const directory = lstatSync(dir, { throwIfNoEntry: false });
  if (directory && !directory.isDirectory()) throw Error("unsafe receipt directory");
  const file = lstatSync(join(root, receiptPath), { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1 || file.size > 32 * 1024 * 1024)) {
    throw Error("unsafe receipt file");
  }
  return file;
}

function store(root: string, record: object) {
  checkPath(root);
  const dir = join(root, ".synrex-seal");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, randomUUID() + ".tmp");
  try {
    writeFileSync(temp, JSON.stringify(record, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, join(root, receiptPath));
  } finally {
    rmSync(temp, { force: true });
  }
}

export function readReceipt(root: string): Receipt {
  if (!checkPath(root)) throw Error("missing receipt: run synrex-seal test first");
  const receipt: Receipt = JSON.parse(decode(readFileSync(join(root, receiptPath))));
  if (receipt?.version !== 1) throw Error("invalid or incomplete receipt");
  const { receiptSha256, ...body } = receipt;
  const { baselineSha, indexSha256, files, fingerprint } = body;
  if (digest(body) !== receiptSha256 || !Array.isArray(files) ||
      typeof baselineSha !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(baselineSha) ||
      typeof indexSha256 !== "string" || !/^[0-9a-f]{64}$/.test(indexSha256) ||
      (body.test?.exitCode !== null && !Number.isSafeInteger(body.test?.exitCode)) ||
      digest({ baselineSha, indexSha256, files }) !== fingerprint ||
      typeof body.passed !== "boolean" || !/^[a-f0-9]{64}$/.test(body.test?.commandSha256)) {
    throw Error("invalid receipt checksum or schema");
  }
  return receipt;
}

// An atomic POSIX rename cannot replace another writer's nonempty directory.
// Empty directories need no snapshot exclusions. A unique child lets concurrent
// recoveries remove only the observed dead owner, never a successor.
function lockWriter(root: string) {
  checkPath(root);
  const dir = join(root, ".synrex-seal");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, "test.lock");
  const existing = lstatSync(lock, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isDirectory()) throw Error("unsafe test lock");
    const owners = readdirSync(lock, { withFileTypes: true });
    if (owners.length) {
      const [owner] = owners;
      const match = /^([1-9]\d*)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.exec(owner.name);
      if (owners.length !== 1 || !owner.isDirectory() || !match) throw Error("unsafe test lock");
      try {
        process.kill(Number(match[1]), 0);
        throw Error("test already running");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      rmdirSync(join(lock, owner.name));
    }
  }
  const pending = mkdtempSync(join(dir, "writer-"));
  const owner = process.pid + "-" + randomUUID();
  try {
    mkdirSync(join(pending, owner));
    renameSync(pending, lock);
  } catch (error) {
    rmSync(pending, { recursive: true, force: true });
    if (["ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw Error("test already running");
    }
    throw error;
  }
  return () => {
    rmdirSync(join(lock, owner));
    try {
      rmdirSync(lock);
    } catch (error) {
      // A successor may already have replaced the empty directory.
      if (!["ENOTEMPTY", "EEXIST", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  };
}

export function runTest(root: string, args: string[]) {
  const sha = baseline(root);
  if (git(root, ["ls-files", "-z", "--", receiptPath]).length ||
      git(root, ["ls-tree", "-z", sha, "--", receiptPath]).length) {
    throw Error("reserved receipt path is tracked");
  }
  const release = lockWriter(root);
  try {
    return recordTest(root, args, sha);
  } finally {
    release();
  }
}

function recordTest(root: string, args: string[], sha: string) {
  // Invalidate old success even if the new test crashes or sampling fails.
  const nonce = randomUUID();
  store(root, { pending: nonce });
  const before = snapshot(root);
  const test: Receipt["test"] = { commandSha256: digest(args), exitCode: null, signal: null };
  let reason: string | undefined;
  try {
    if (before.state.baselineSha !== sha) throw Error("baselineSha changed before test");
    if (before.violation) throw Error(before.violation);
    const child = spawnSync(args[0], args.slice(1), { cwd: root, env: checkoutEnv(), stdio: "inherit" });
    test.exitCode = child.status;
    test.signal = child.signal;
    if (child.error) throw child.error;
    if (child.status !== 0) throw Error(`test failed: ${child.signal ?? "exit " + child.status}`);
    compare(before.state, snapshot(root));
  } catch (error) {
    reason = describe(error);
  }

  if (!checkPath(root) || JSON.parse(decode(readFileSync(join(root, receiptPath))))?.pending !== nonce) {
    throw Error("receipt replaced during test");
  }
  const body: Omit<Receipt, "receiptSha256"> = {
    version: 1, ...before.state, fingerprint: digest(before.state), test,
    passed: reason === undefined, ...(reason !== undefined && { reason }),
  };
  store(root, { ...body, receiptSha256: digest(body) });
  if (reason !== undefined) throw Error(reason);
  return body;
}

export function verify(root: string) {
  const sha = baseline(root);
  const receipt = readReceipt(root);
  if (!receipt.passed || receipt.test.exitCode !== 0 || receipt.test.signal !== null) {
    throw Error(`no passing test: ${receipt.reason ?? "test did not succeed"}`);
  }
  if (sha !== receipt.baselineSha) throw Error(`baselineSha changed: ${receipt.baselineSha} -> ${sha}`);
  const current = snapshot(root);
  compare({ baselineSha: receipt.baselineSha, indexSha256: receipt.indexSha256, files: receipt.files }, current);
  if (readReceipt(root).receiptSha256 !== receipt.receiptSha256) throw Error("receipt changed during verification");
  return { ...current, receipt };
}
