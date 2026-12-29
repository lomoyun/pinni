---
schemaVersion: 1
id: init-agent-delegation
title: 让初始化入口明确何时使用子 Agent
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-29T02:19:05.153Z
updatedAt: 2026-12-29T02:45:16.459Z
---
目标：在共享协作入口前置子 Agent 的使用判断，让主 Agent 区分直接完成、独立并行和独立分析或验收。范围：初始化模板、对应测试及本仓库受管区块；不改指南和调度机制。验收：协作有明确收益才派发，派发前读取指南，保留子 Agent 边界与 1800 字节上限；init、update 和只读 hook 使用同一入口，仓库检查与打包验证通过。
<!-- pinni:plan -->
- [ ] S1: 实现并验证
