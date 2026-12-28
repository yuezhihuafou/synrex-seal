# synrex-seal

[GitHub](https://github.com/yuezhihuafou/synrex-seal) · Wangyu Sun &lt;sunwangyu25@mails.ucas.ac.cn&gt;

**测试通过的那份代码，跟你准备交付的是同一份吗？** Coding Agent 在测试后塞进一个被忽略的配置文件，或者把修改暂存、提交，普通 `git diff` 都可能一行不输出。

把测试结果绑到 Git 工作区，交付前复验，再从测过的文件生成补丁。

[English](README.md) · [接入 Agent 和 CI](integrations/README.md) · [实测日志](launch/evidence/redteam.txt) · MIT

```sh
npm ci
npm run build
npm run redteam
export SEAL_CLI="$PWD/dist/cli.js"
```

拿到源码后也能直接跑 `node src/cli.ts redteam`，本轮使用 Node.js 22.22.2。演示只在临时仓库操作，无需模型、账号或后台服务。

```text
$ printf late > input.local
$ git diff
exit=0 stdout=0B
$ synrex-seal verify
FAIL verify: ignored input: "input.local"
exit=1
```

演示仓库已经通过测试，并提交了 `*.local` 这条忽略规则。装好开发依赖后，运行 `npm run check:package` 可复现全过程。

## 在自己的项目里用

在同一个终端保留 SEAL_CLI 并切换到目标项目。需要 Node.js 20+、Git 和 POSIX 环境。从已有提交的可信仓库根目录运行。把 `.synrex-seal/receipt.json` 留在 Git 之外，选择不会改写输入的测试命令。

```sh
node "$SEAL_CLI" test -- npm test
node "$SEAL_CLI" verify
node "$SEAL_CLI" export --out ../delivery.patch
(cd .. && sha256sum -c delivery.patch.sha256)
```

- **test** 在运行前冻结 HEAD（`baselineSha`）、暂存区状态及已跟踪、未跟踪和被忽略文件的 SHA-256 清单，结束后复查。回执记录命令参数摘要、退出状态和工作区指纹。测试失败或输入发生变化，之前的成功记录就会失效。
- **verify** 发现漂移、回执缺失或采样错误时，说明原因并以非零状态退出。先查清变化，再决定是否重测。
- **export** 复验后用临时 Git 索引和对象库生成补丁，在临时索引回放并核对结果。补丁记录相对基线的工作区最终内容，包括新增和删除。仅存在于暂存区的中间版本留在原索引。空补丁、目标已存在都会被拒绝。建议输出到仓库外，避免新增产物让回执失效。

每个检出目录同时只允许一个测试写回执。工具在确认旧进程的 PID 已不存在时回收 `.synrex-seal/test.lock` 目录锁。待定回执不能通过复验。测试命令和 Git 采样都会忽略继承的 Git 路径覆盖变量。已扫描的基线含有文件而索引缺失时，检查失败。

导出文件名不能含控制字符或反斜杠。目标目录须已存在并支持硬链接。补丁和校验文件分别完整写出后才出现在目标路径，两次操作相互独立。使用前请确认退出状态并校验摘要。

## 八例对照

普通 `git diff` 比较工作区与暂存区。下表记录了每个临时仓库的实测输出。每例先跑通过对照，非 Git 目录那一例会报错，调用方必须把错误传下去。

| 用例 | 普通 diff 退出码 / 标准输出 | Seal 退出 1 的原因 |
| --- | --- | --- |
| `ignored-after-approval` | 0 / 0 B | 复验发现新增的忽略文件 |
| `worker-commit-bypass-reset` | 0 / 0 B | 重置到 HEAD 后，提交仍偏离原基线 |
| `diff-ignored` | 0 / 0 B | 测试前已有被忽略的输入 |
| `diff-binary` | 0 / 0 B | 未跟踪文件含 NUL 字节 |
| `diff-large` | 0 / 0 B | 新增文件达 131,073 字节 |
| `diff-nongit` | 129 / 0 B | 无法获取 Git 状态 |
| `readonly-dirty` | 0 / 0 B | 测试中改写并暂存了已跟踪文件 |
| `readonly-already-dirty` | 0 / 0 B | 文件仍显示 `??`，内容却变了 |

```text
SUMMARY blocked=8/8 counterexamples=0 harness_errors=0 controls=8/8
```

## 回执能证明什么

这是本地一致性检查。测试命令、执行环境、Git 配置和回执存放位置需要可信。能控制它们的人可以重新签发一张通过回执。两次采样之间写入又恢复的变化也可能漏掉。面对不可信执行者，仍需隔离和独立复核。工具没有审批或合并操作。

- 跳过 `.git`、`node_modules`、`.venv`、`dist`、`build` 目录及回执自身。空目录、链接指向的外部内容、环境变量和外部服务不进入指纹。
- 其余被忽略的文件即使早已存在，也会阻断测试。新增或改写的文件含 NUL 或超过 128 KiB、暂存的二进制差异、未跟踪的符号链接也会被拒绝。工作区快照上限为 4,096 个文件、32 MiB，适合小型独立检出目录。
- 补丁保留 Git 能表达的文件模式和原始内容。分享前检查未跟踪文件是否含敏感信息。校验和能发现损坏，无法证明发送者身份。

工具抽离自 [Synrex](https://github.com/yuezhihuafou/synrex)。回归推动了两处改变，创建任务时冻结基线，只读步骤前后核对字节。独立 CLI 只用 Node 内置模块和 Git。[MCP 服务](integrations/README.md) 只提供状态、复验和导出。

**本地验收** · `npm ci && npm test && npm run check:package && npm run scan`
