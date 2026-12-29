# Pinni development

This repository implements Pinni on the Lite fork. See docs/contracts.md.
Use one main agent by default. No prescribed thinking method, workflow phases,
raw-chat retrieval, subprocess workers or public publishing.

- Core owns task/storage/context/knowledge contracts; CLI owns args/templates/Git.
- Read docs/contracts.md before changing persistence or integration contracts.
- Retain unknown task metadata and all user attachments during migration.
- Use relative POSIX paths and LF-normalized content revisions.
- Never overwrite user edits silently. Mutations use atomic writes and a lock.
- Read-only/native plan mode must have no persistence or Git side effects.
- Run pnpm lint, pnpm typecheck, pnpm test and the packed CLI smoke test.
- Distinguish test evidence, live-host acceptance, task done, commit and push.
- Preserve LICENSE, COPYRIGHT and upstream commit provenance.

Use the shared Task / PRD / Plan / per-session Trace model for project history.
Record decisions and verification outcomes, not private reasoning or raw chats.

<!-- PINNI:START -->
# Pinni 协作约定
跟随用户语言，默认简明中文。先说结果，再说依据和下一步。

## 什么时候不用 Pinni
问答、排查、审阅、讨论、单独验证、已授权 Git 操作、可一次改完并验证的低风险小修。只读或计划用 --read-only，不写状态、不动 Git。按需记规则和决策；PRD 单独写一行“规则：.pinni/spec/口径.md”即可带入。

## 什么时候建 Task
独立交付、跨模块、重要契约变更、接力或独立验收。仅复用同范围、同验收的未结任务。
1. pinni task new "标题" --id <id> --start --brief "目标、范围、验收"
2. 验证后 pinni task finish <id> --expect <task.revision> --summary "结果" --check "实测结果" --changed <路径> --text

预审计划、指定视图或代码归属时分步 new→start。复用上下文、返回的 revision 和有效证据；手改或冲突用 task show 核对。列表：pinni task list --text

## 何时用子 Agent
主 Agent 按复杂度、依赖和风险判断：简单、范围集中或强耦合就自己做；可并行、分头交付或需独立分析、验收时主动评估。
能提效、提质或减轻上下文负担才派发，派发前读 pinni guide collaboration --text。
子 Agent 禁改 .pinni/、禁止提交推送、禁止递归派发。
按风险验证，不默认专审或全测。只清本次冗余，不扩大重构。

## 中立接力
pinni context <id> 接手，next 仅供参考；独立验收加 --view verify，核对标准和 diff。只记目标、约束、改动、实测、阻塞和待办，不写私密思考、原始聊天、偏好或密钥。
保留用户修改，提交需授权，禁自授自动提交权，未经明确要求不主动 push。分别报告验证、任务状态、提交和推送。
<!-- PINNI:END -->
