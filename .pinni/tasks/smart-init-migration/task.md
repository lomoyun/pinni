---
schemaVersion: 1
id: smart-init-migration
title: 统一智能初始化与旧项目迁移
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-21T06:44:23.735Z
updatedAt: 2026-12-21T07:16:54.117Z
---
用 pinni init 统一普通初始化和 Trellis/TLL 或旧指令迁移；只读预览、限定 Agent 整理方案、版本确认、安全备份与中断恢复。兼容旧入口，不增加日常上下文。验收：历史与权限隔离、按需知识加载、冲突和过期拒写、独立打包与单文件迁移，顺序运行 lint/typecheck/test/smoke:pack/smoke:global。仅隔离验证，不迁移业务项目、不全局安装或提交推送。
<!-- pinni:plan -->
- [ ] S1: 实现并验证
