---
schemaVersion: 1
id: global-cli
title: Pinni 全局安装与升级
creator: lomoyun
owner: lomoyun
status: done
createdAt: 2026-12-21T05:41:11.235Z
updatedAt: 2026-12-21T05:55:51.553Z
---
目标：从 GitHub 源码构建用户级独立 CLI，支持独立初始化、按提交快进升级、保护和卸载。范围：根脚本、锁定 esbuild、安装器、隔离测试、手动三平台 CI、README。验收：按顺序通过 lint、typecheck、test、smoke:pack、smoke:global，核验路径、冲突、回退与项目数据保留。不修改本机全局环境或触发远端工作流。
<!-- pinni:plan -->
- [ ] S1: 实现并验证
