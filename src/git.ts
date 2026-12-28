import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { devNull } from "node:os";
import { resolve } from "node:path";

export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export const digest = (value: unknown) => sha256(JSON.stringify(value));
export const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

interface GitOptions {
  env?: NodeJS.ProcessEnv;
  input?: Buffer | string;
  allowNoMatch?: boolean;
}

// The test and the sampler must see the same checkout.
export function checkoutEnv() {
  const env = { ...process.env };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE",
    "GIT_LITERAL_PATHSPECS", "GIT_GLOB_PATHSPECS", "GIT_NOGLOB_PATHSPECS", "GIT_ICASE_PATHSPECS"]) delete env[key];

  return env;
}

// Never refresh the user's index.
export function git(root: string, args: string[], options: GitOptions = {}): Buffer {
  const res = spawnSync("git", [
    "--no-optional-locks", "--no-replace-objects",
    "-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false", "-c", "core.splitIndex=false",
    ...args,
  ], {
    cwd: root, env: { ...checkoutEnv(), GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "", ...options.env },
    input: options.input, timeout: 30_000, maxBuffer: 96 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (res.error || (options.allowNoMatch && res.stderr.length) ||
      (res.status !== 0 && !(options.allowNoMatch && res.status === 1))) {
    const reason = res.error?.message || res.stderr.toString().trim() || res.signal || res.status;
    throw Error(`git unavailable (${args[0]}): ${reason}`);
  }
  return res.stdout;
}

export function decode(data: Buffer): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
}

export function gitPath(root: string, ...args: string[]) {
  return resolve(root, decode(git(root, ["rev-parse", ...args])).replace(/\n$/, ""));
}

export function records(data: Buffer): string[] {
  return decode(data).split("\0").filter(Boolean);
}

export function baseline(root: string): string {
  if (decode(git(root, ["rev-parse", "--is-inside-work-tree", "--show-prefix"])) !== "true\n\n") {
    throw Error("git unavailable: run from the repository root");
  }
  const sha = decode(git(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw Error("invalid baselineSha");
  return sha;
}
