import { linkSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { decode, git, gitPath, sha256 } from "./git.ts";
import { verify } from "./seal.ts";
import { receiptPath, type Snapshot } from "./snapshot.ts";

function makePatch(root: string, { changes, state }: Snapshot) {
  const temp = mkdtempSync(join(tmpdir(), "seal-index-"));
  try {
    const objects = gitPath(root, "--git-path", "objects");
    if (objects.includes(delimiter)) throw Error("unsupported Git object directory");
    const env = {
      GIT_INDEX_FILE: join(temp, "index"),
      GIT_OBJECT_DIRECTORY: join(temp, "objects"),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
    };
    mkdirSync(env.GIT_OBJECT_DIRECTORY);
    const run = (args: string[], input?: Buffer | string) => git(root, args, { env, input });
    run(["read-tree", state.baselineSha]);

    // Feed the exact verified bytes to Git. No working-tree clean filters or second file reads.
    const remove: string[] = [], add: string[] = [];
    for (const [path, blob] of changes) {
      if (!blob) {
        remove.push(`0 ${"0".repeat(state.baselineSha.length)}\t${path}\0`);
        continue;
      }
      const oid = decode(run(["hash-object", "--no-filters", "-w", "--stdin"], blob.data)).trim();
      if (oid !== blob.oid) throw Error(`Git blob mismatch: ${JSON.stringify(path)}`);
      add.push(`${blob.mode} ${oid}\t${path}\0`);
    }
    run(["update-index", "-z", "--index-info"], remove.concat(add).join(""));
    const tree = decode(run(["write-tree"])).trim();
    const patch = run(["diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv",
      "--no-color", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", state.baselineSha, tree, "--"]);
    if (!patch.length) throw Error("empty patch: no changes against baselineSha");
    // Refuse output if the patch cannot rebuild the very same tree from the baseline.
    run(["read-tree", state.baselineSha]);
    run(["apply", "--cached", "--whitespace=nowarn", "-"], patch);
    if (decode(run(["write-tree"])).trim() !== tree) throw Error("patch round trip failed");
    return patch;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function patchPath(root: string, output: string) {
  if (!output || /[\p{Cc}\\]/u.test(output) || /(?:^|\/)\.{0,2}$/.test(output)) {
    throw Error("unsafe patch destination");
  }
  // Resolve the parent on disk: a symlink followed by ".." is not a lexical no-op.
  const path = isAbsolute(output) ? output : root + sep + output;
  const parent = decode(realpathSync.native(dirname(path), { encoding: "buffer" }));
  const destination = join(parent, basename(path));
  const common = realpathSync.native(gitPath(root, "--git-common-dir"));
  const gitDir = realpathSync.native(gitPath(root, "--absolute-git-dir"));
  if (destination.split(sep).includes(".git") || relative(root, destination) === receiptPath ||
      [common, gitDir].some(dir => destination.startsWith(dir + sep))) {
    throw Error("unsafe patch destination");
  }
  return destination;
}

// Prepare both files privately on the destination filesystem. A hard link
// publishes a complete file atomically without ever replacing an existing one.
function publish(destination: string, patch: Buffer, hash: string) {
  const dir = mkdtempSync(join(dirname(destination), ".seal-export-"));
  const file = join(dir, "patch");
  const name = basename(destination);
  try {
    writeFileSync(file, patch, { mode: 0o600, flag: "wx" });
    writeFileSync(file + ".sha256", `${hash}  ${name === "-" ? "./-" : name}\n`, { mode: 0o600, flag: "wx" });
    linkSync(file, destination);
    try {
      linkSync(file + ".sha256", destination + ".sha256");
    } catch (error) {
      const current = lstatSync(destination, { bigint: true, throwIfNoEntry: false });
      const own = lstatSync(file, { bigint: true });
      if (current?.ino === own.ino && current.dev === own.dev) rmSync(destination, { force: true });
      throw error;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function exportPatch(root: string, output: string) {
  const candidate = verify(root);
  const destination = patchPath(root, output);
  const patch = makePatch(root, candidate);
  const hash = sha256(patch);
  if (verify(root).receipt.receiptSha256 !== candidate.receipt.receiptSha256) {
    throw Error("receipt changed during export");
  }
  publish(destination, patch, hash);
  return { hash, baselineSha: candidate.state.baselineSha, fingerprint: candidate.receipt.fingerprint };
}
