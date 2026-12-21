# Pinni（小图钉）

一个轻量的 AI 编程协作工具。

最早是从 [Trellis](https://github.com/mindfold-ai/trellis) 拉下来改的，中间经历过一版 `tll-lite`，后来干脆把用不上的东西全砍掉、重写简化成现在这样。整个项目纯 TypeScript 写完，跑在 Node.js 20+ 上，去掉了 Python，第三方依赖也只留了 `yaml` 和 `commander`。

起名叫“小图钉”挺直白的：平时写代码该怎么干就怎么干，真遇到重要任务时，拿它把目标、边界和验收标准“钉”在仓库里。中途换窗口、换模型，或者过两天回头验收，上下文都不会散。

上游基线、许可证和版权信息保留在 [UPSTREAM.md](UPSTREAM.md)、[LICENSE](LICENSE) 和 [COPYRIGHT](COPYRIGHT)。

## 为什么折腾这个

用 AI 写代码久了，有几件事挺让人头疼：

- **小改动也要走大流程**：明明就改两行配置、修个小 bug，非得先建任务写文档，纯属给自己添乱。
- **换个会话就容易跑偏**：新开的窗口接手任务，要么摸不清现状，要么盲信上一个窗口留下的“自我感觉良好”的总结。
- **验收不够客观**：让干活的人对着自己的步骤自查，经常看走眼；最好把实现过程藏起来，只对照最初的目标和真实代码来验。
- **不想往每个项目里塞一堆提示词文件**：规则越写越长，占上下文不说，换个工具还得到处同步。

Pinni 基本就是照着这几个痛点改出来的。

## 平时怎么用，有哪些顺手的设计

### 小事直接干，大事再建 Task

问问题、看代码、跑测试、明确要做的 Git 操作、改一两个文件就能搞定的小修小补，或者单纯沉淀一条规范，都不用建 Task。只有正经的新功能、跨模块改造、动了接口或数据结构，或者需要交接、独立验收的活，才建个 Task 钉住。

### 交接只留事实，验收不看过程

- `pinni context <id>` 默认给的是执行视图，会把上任用的工具和身份信息抹掉，接手时只看客观事实，不顺着前任的套路往下滑。
- `pinni context <id> --view verify` 是给独立验收用的，会把实现计划（Plan）和前任写的总结统统隐去，只留任务目标、硬约束、验收标准和客观核查线索，避免验收被带偏。
- 每个会话的状态和实跑验证记录是分开提取的，不会因为最后标了个 `done` 就把前面跑过的测试结果冲掉。

### 本地搜项目文档，不搭额外服务

`pinni recall` 和 `pinni read` 会直接扫项目里的 `.pinni/spec/`、`.pinni/project.md`、`README` 和 `docs/`，中英文都能搜，顺带给出章节和行号。要是某篇文档后面被改过，或者标了废弃（`superseded_by`），读取时会提醒你内容可能过期了。

### 大任务按需拆着做

真遇到复杂、适合并行拆分的活，不用往每个业务仓库复制一堆协作协议，直接看 CLI 内置的 `pinni guide collaboration`。思路很朴素：主 Agent 专心想方案、拆任务、定接口和最后验收，具体的子活按难易派给合适档位的模型去干；同一类错连续卡两次，就直接收回来自己接手。

### 少打扰，也不乱动你的仓库

- 写进 `AGENTS.md` 的协作约定尽量短，不绑死具体模型名，核心要求就是先说结论、再给依据、好好说人话。
- 命令行尽量省事：开任务不传 `--session` 会自动建一个隔离会话，后面接着操作只要当前任务只绑了一个会话就自动续用（多窗口撞车会直接报错拦住）；记检查点或收尾时可以直接传 `--check`、`--unverified`、`--blocker` 这些参数，不用手搓 JSON（`--input` 也保留着）。
- 默认输出 JSON 方便程序和 Agent 读，自己看加上 `--text` 就是简洁的中文。
- `pinni init` / `update` 会顺手在项目根目录的 `.gitignore` 里维护一小段忽略规则，把 `.pinni/.local/` 挡在 Git 外面，不会动你原有的规则；`.pinni/.gitignore` 里也会留一份兜底。

## 快速开始

环境需要 **Node.js 20+** 和 **Git**（在本仓库开发构建需要 **pnpm 10**）。

```powershell
pnpm install
pnpm build
pnpm pinni --help

# 初始化到目标项目（会生成共享配置，并在根目录 .gitignore 加上忽略块）
node packages/cli/bin/pinni.js --root E:/your/project init -u lomoyun --platforms codex

# 检查项目状态和 Git 忽略规则有没有生效
pinni status --text
```

### 日常三步走

遇到需要钉下来的任务，平时基本就这三步：

```powershell
# 1. 新建任务（默认生成单文件 .pinni/tasks/<id>/task.md）
pinni task new "实现登录校验" --id login

# 2. 开始干活（没传 --session 会自动建一个隔离会话并绑到 login）
pinni task start login --expect <revision>

# 3. 记下验证结果并收尾（不用手抄 --session，也不用写 JSON 文件）
pinni task finish login --expect <revision> `
  --summary "完成登录校验与单测" `
  --check "pnpm test: 18 passed" `
  --unverified "未测生产网关"
```

### 常用辅助命令

```powershell
# 看任务上下文
pinni context login --text                   # 正常执行看这个
pinni context login --view verify --text     # 独立验收看这个（隐去计划和前任自述）
pinni context login --view full              # 人工查全量信息

# 查项目文档和规范
pinni recall "回调 幂等" --text
pinni read "<ref>" --text

# 大任务编排指南 & 查看本机会话
pinni guide collaboration --text
pinni session list --text
```

### 本地自动提交（默认关闭）

Pinni 默认不会擅自帮你 `commit`，也**绝不会自动 `push`**。真需要在当前会话里允许它自动提交 `.pinni/` 记录时，可以手动开一下，用完随时关掉：

```powershell
pinni --session <uuid> policy grant --scope records --duration session --ack allow-local-commits
pinni policy show
pinni policy revoke
```

## 旧项目迁移

CLI 本身不再背历史迁移代码。手里还有以前用 `.tll/` 或 `.trellis/` 的老项目、想升级到 `.pinni/` 的话，单独跑一下迁移脚本就行：

```powershell
# 先预览会改什么
node scripts/migrate-to-pinni.mjs E:/your/project --dry-run

# 确认没问题再动手
node scripts/migrate-to-pinni.mjs E:/your/project --apply -u lomoyun
```

## 开发与自检

改动后顺手跑一遍检查：

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm smoke:pack
```

如果想看更细的存储格式、契约设计或平台适配说明，可以看 [docs/contracts.md](docs/contracts.md) 和 [docs/platforms.md](docs/platforms.md)。
