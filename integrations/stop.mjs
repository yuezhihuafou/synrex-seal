import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
let response = {};
try {
  const event = JSON.parse(readFileSync(0, "utf8"));
  if (process.argv.length !== 2 || event.hook_event_name !== "Stop" ||
      (event.stop_hook_active !== undefined && typeof event.stop_hook_active !== "boolean")) {
    throw Error("Invalid Stop event");
  }
  const verification = spawnSync(process.execPath, [cli, "verify"], { stdio: "ignore" });
  if (verification.status !== 0) {
    // Codex treats the reason as a fresh prompt. Never interpolate filenames or process output.
    const reason = "synrex-seal verification failed. Report that delivery is unverified. Do not replace the receipt or claim approval.";
    response = event.stop_hook_active ? { systemMessage: reason } : { decision: "block", reason };
  }
} catch {
  response = { systemMessage: "Invalid Stop event. Delivery is unverified." };
}
process.stdout.write(JSON.stringify(response) + "\n");
