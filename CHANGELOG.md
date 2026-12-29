# synrex-seal v0.1.0

Associate a Git worktree snapshot with a test result and verify it before exporting the delivery patch.

## Install from a release

Node.js 20 or later, npm and Git. Use a POSIX shell to build from source.

Download `synrex-seal-0.1.0.tgz` and `SHA256SUMS` from the [release page](https://github.com/yuezhihuafou/synrex-seal/releases/tag/v0.1.0). In the download directory, verify the file with `sha256sum --check --ignore-missing SHA256SUMS` on Linux. Install it in a dedicated environment.

```sh
npm install --global ./synrex-seal-0.1.0.tgz
synrex-seal --help
```

## Reproduce the example

The tagged source includes the example inputs and tests. Run these commands from a new directory.

```sh
git clone --depth 1 --branch v0.1.0 https://github.com/yuezhihuafou/synrex-seal.git
cd synrex-seal
npm ci --ignore-scripts
npm run build
node dist/cli.js --help
npm test
```

See the [README](https://github.com/yuezhihuafou/synrex-seal/blob/v0.1.0/README.md) for assumptions and limitations. Released under the [MIT license](https://github.com/yuezhihuafou/synrex-seal/blob/v0.1.0/LICENSE).
