---
name: f-maintenance
description: 修改、重构或测试 F 自身时使用。保留现有功能和用户数据，隔离构建与相关功能检查通过后提交延迟更新。
---

先读取本技能资源根下的 references/maintenance.md，并遵守完整流程。该文件是自维护规则的唯一来源。

开始前备份受影响源码与数据至 F 的 maintenance 目录；保持正在运行的 F 和 Agent 存活。
日常迭代用 `python3 ui/desktop/tests/check.py <主题或本轮修改路径>` 只运行相关检查。输入框用 `input`，消息展示用 `chat`，渲染用 `blender`。用 `--list` 预览计划。
正式交付时调用一次 prepare-update.py，只运行改动相关检查。只有用户明确要求才运行完整回归、压力测试或真实模型验收。
模型测试使用隔离项目与会话，记录实际模型 ID、工具结果、失败和退出码；不得把未执行的功能标为通过。
清理只移除已验证无调用者的重复代码和临时制品；保留用户数据、凭据及磁盘/网络/安装边界的必要错误处理。
最后运行 ui/desktop/scripts/prepare-update.py。内置 Agent 成功发布后只回复与 announcement 一致的百字以内中文公告，不再启动工具；外部维护可按指南只读确认新进程、安装回执与窗口后再回复。不得改动已验证制品或提前终止 F。
