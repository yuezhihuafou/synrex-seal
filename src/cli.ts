#!/usr/bin/env node
import { exportPatch } from "./export.ts";
import { describe } from "./git.ts";
import { redteam } from "./redteam.ts";
import { runTest, verify } from "./seal.ts";

const usage = `synrex-seal test -- <command> [args...]
synrex-seal verify
synrex-seal export --out <patch>
synrex-seal redteam [case-name]`;

const [action, ...args] = process.argv.slice(2);
const root = process.cwd();
try {
  if (action === "test" && args[0] === "--" && args[1]) {
    const receipt = runTest(root, args.slice(1));
    console.log(`PASS test exit=0 files=${receipt.files.length} fingerprint=${receipt.fingerprint}`);
  } else if (action === "verify" && !args.length) {
    const { receipt } = verify(root);
    console.log(`PASS verify baselineSha=${receipt.baselineSha} fingerprint=${receipt.fingerprint}`);
  } else if (action === "export" && args.length === 2 && args[0] === "--out" && args[1]) {
    const { hash, baselineSha, fingerprint } = exportPatch(root, args[1]);
    console.log(`PASS export sha256=${hash} baselineSha=${baselineSha} fingerprint=${fingerprint}`);
  } else if (action === "redteam" && args.length <= 1) {
    redteam(args[0]);
  } else if (action === "--help" || action === "-h") {
    console.log(usage);
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(`FAIL ${action}: ${describe(error)}`);
  process.exitCode = 1;
}
