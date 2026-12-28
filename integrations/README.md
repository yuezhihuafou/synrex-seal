# Hand off a tested checkout

Use a trusted Git checkout and launch from its root. The examples assume a POSIX shell, Node.js and Git. In an npm project, install the published package with `npm install --save-dev --save-exact synrex-seal@0.1.0`. For a local trial, install the tarball produced by `npm pack` from a separate directory instead. Keep the lockfile.

Install the chosen templates **before** creating a receipt. Merge JSON into existing configuration where needed. The test owner runs the project's real test command, for example

```sh
./node_modules/.bin/synrex-seal test -- npm test
./node_modules/.bin/synrex-seal verify
```

The hooks and MCP tools never create a passing receipt or approve delivery. Anyone with shell or file write access can still replace local evidence. Use a separate trusted checkout for consequential review.

## MCP over stdio

Start `node node_modules/synrex-seal/integrations/mcp/server.mjs` in the checkout. For clients using the following JSON shape, set the process working directory to the repository root in the host.

```json
{
  "mcpServers": {
    "synrex-seal": {
      "command": "node",
      "args": ["node_modules/synrex-seal/integrations/mcp/server.mjs"]
    }
  }
}
```

Each tool takes `{}`. The host fixes the checkout at startup. No tool accepts a command, destination or repository path.

| Tool | Result |
| --- | --- |
| `seal_status` | Receipt presence, last result and digests. `verified: false` means this call did no comparison. |
| `seal_verify` | Rechecks the current files. A failed check returns `isError: true`. Run the CLI locally for details. |
| `seal_export` | Rechecks before writing. Returns paths to a patch and its checksum in a new private directory under the system temporary root. Move or remove the files after review. |

The temporary root must be outside the checkout. Keep the stdio client and server on a trusted machine. The patch can contain untracked file contents. Review it before sharing.

The server handles the [MCP initialization handshake](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) and [per-request version metadata](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning), including [server discovery](https://modelcontextprotocol.io/specification/2026-07-28/server/discover).

## Claude Code and Codex

| Client | Copy from `node_modules/synrex-seal/integrations/` | Destination in the project |
| --- | --- | --- |
| [Claude Code Stop hook](https://code.claude.com/docs/en/hooks#stop) | [claude-code/settings.json](claude-code/settings.json) | `.claude/settings.json` |
| [Codex Stop hook](https://developers.openai.com/codex/hooks) | [codex/hooks.json](codex/hooks.json) | `.codex/hooks.json` |
| [Codex skill](https://developers.openai.com/codex/skills) | [codex/synrex-seal/SKILL.md](codex/synrex-seal/SKILL.md) | `.agents/skills/synrex-seal/SKILL.md` |

Review and enable the hook in the host. In Codex, use `/hooks` to trust the exact definition. Invoke `$synrex-seal` for a handoff check.

Each Stop hook runs `verify` at the Git root. A failure asks the agent once to report unverified delivery. If the host marks the continuation active, the hook shows a warning to avoid a loop. Hooks are advisory. A disabled hook or an interrupted turn can skip this feedback. Enforce delivery separately by checking the exit code of `verify` or `export`.

## GitHub Actions

Copy [github/synrex-seal.yml](github/synrex-seal.yml) to `.github/workflows/synrex-seal.yml` in an npm project with a committed lockfile and a real `npm test` script. The workflow uses [checkout](https://github.com/actions/checkout) with credential persistence disabled and [setup-node](https://github.com/actions/setup-node) with automatic caching off.

CI creates a fresh receipt against the event checkout after `npm ci`. It checks the commit and workspace again before handoff. It cannot see local untracked files left behind by a developer. A clean checkout may have no patch, so this job only tests and verifies. Keep tests read-only outside the documented excluded directories.
