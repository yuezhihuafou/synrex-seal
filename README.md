# synrex-seal

[GitHub](https://github.com/yuezhihuafou/synrex-seal) · Wangyu Sun &lt;sunwangyu25@mails.ucas.ac.cn&gt;

**Did the tests pass on the code you’re about to ship?** A coding agent can add an ignored input, stage an edit or commit its work after tests pass. In each case, plain `git diff` can print nothing.

Bind a test run to a Git workspace. Recheck it before handoff. Export the exact tested changes as a patch.

[简体中文](README.zh-CN.md) · [Agent integrations](integrations/README.md) · [run log](launch/evidence/redteam.txt) · MIT

```sh
npm ci
npm run build
npm run redteam
export SEAL_CLI="$PWD/dist/cli.js"
```

From a source checkout, run `node src/cli.ts redteam` directly with Node.js 22.22.2. The demo uses disposable repositories and needs no model, account or service.

```text
$ printf late > input.local
$ git diff
exit=0 stdout=0B
$ synrex-seal verify
FAIL verify: ignored input: "input.local"
exit=1
```

This run started with a passing receipt and a tracked `*.local` ignore rule. Reproduce it with `npm run check:package` after installing development dependencies.

## Use it on your checkout

Keep SEAL_CLI set in the same shell and switch to your project. Use Node.js 20+ and Git on a POSIX system. Start at the root of a trusted checkout with a commit. Keep `.synrex-seal/receipt.json` out of Git. Choose a test that leaves the inputs alone.

```sh
node "$SEAL_CLI" test -- npm test
node "$SEAL_CLI" verify
node "$SEAL_CLI" export --out ../delivery.patch
(cd .. && sha256sum -c delivery.patch.sha256)
```

- **Test** freezes HEAD (`baselineSha`), index state and a SHA-256 inventory of tracked, untracked and ignored files. It checks again after the command. The receipt records the argument digest, exit status and workspace fingerprint. Failed tests and changed inputs invalidate success.
- **Verify** exits nonzero on drift, missing evidence or a sampling error. Inspect the diagnosis before running a new test.
- **Export** rechecks, builds a temporary Git index and object store, then reapplies the patch there to check the resulting tree. It exports the final working files against the baseline, including new files and deletions. Staged-only versions stay in your index. Empty patches and existing destinations are refused. Write outside the checkout so the output itself won’t invalidate the receipt.

Only one test can write a receipt in a checkout at a time. The local directory lock under `.synrex-seal/test.lock` is reclaimed when its owner PID no longer exists. A pending receipt cannot pass verification. The test command and Git sampler both ignore inherited Git path overrides. A missing index with a nonempty scanned baseline fails the check.

Use a file name without control characters or backslashes for export. Its parent must exist and support hard links. The patch and checksum are each published as complete files. They are separate writes, so check the exit status and checksum before using either.

## Eight regression cases

Plain `git diff` compares the worktree with the index. Here’s what a script relying on that output would see. Each fixture first passed a control. The non-repository case returned an error that a caller must propagate.

| Fixture | Plain diff · exit / stdout | Seal · exit 1 |
| --- | --- | --- |
| `ignored-after-approval` | 0 / 0 B | Verify found a new ignored input |
| `worker-commit-bypass-reset` | 0 / 0 B | Verify found a moved HEAD after reset to HEAD |
| `diff-ignored` | 0 / 0 B | Test refused an existing ignored input |
| `diff-binary` | 0 / 0 B | Test refused untracked NUL bytes |
| `diff-large` | 0 / 0 B | Test refused a 131,073-byte addition |
| `diff-nongit` | 129 / 0 B | Test reported Git unavailable |
| `readonly-dirty` | 0 / 0 B | Test detected a tracked edit followed by staging |
| `readonly-already-dirty` | 0 / 0 B | Test detected a rewrite under the same `??` status |

```text
SUMMARY blocked=8/8 counterexamples=0 harness_errors=0 controls=8/8
```

## What the receipt means

This is a local consistency check. Trust the test command, runner, Git configuration and receipt storage. Someone who controls them can mint a new pass. A snapshot can miss a write that gets reverted between checks. Use isolation and independent review when the worker is untrusted. There is no approval or merge operation.

- The scanner skips `.git`, `node_modules`, `.venv`, `dist` and `build` directories and the receipt itself. Empty directories, external symlink targets, environment variables and services are outside the fingerprint.
- Other ignored inputs block testing, even if they predate the run. New or modified files containing NUL or exceeding 128 KiB, staged binary diffs and untracked symlinks also block it. The snapshot limit is 4,096 files and 32 MiB. Use a small, dedicated checkout.
- Git patches carry Git file modes and raw content. Review untracked files for secrets before sharing. The checksum detects corruption and cannot authenticate a sender.

Extracted from [Synrex](https://github.com/yuezhihuafou/synrex). Its regressions led to pinning the baseline and comparing bytes during read-only steps. This standalone CLI uses Node built-ins and Git. The [MCP server](integrations/README.md) exposes only status, verification and export.

**Contribute** · `npm ci && npm test && npm run check:package && npm run scan`
