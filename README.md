# opencode-session-handoff

OpenCode V2 跨会话编排插件 + 内置 Skill，面向日常多会话协作的三个高频动作：

1. **派单 + 实时监控**：指定供应商 / 模型 / 思考强度（`providerID/modelID#variant`），单路或并行派发多个会话（可选自动建 Git worktree + `node_modules` junction），通过 `session.status` 事件实时监控，空闲时自动把完整回复推回主会话。
2. **跨会话传达**：按 `ses_...` ID 或标题关键词向已有会话发消息（可选先切模型、可选完成后回报）。
3. **收最新 x 轮完整回复**：按完整对话轮次聚合（而非工具中间步），一次取回目标会话最新 `x` 轮完整文本。

## 简易安装

```powershell
git clone https://github.com/NAnD71/opencode-session-handoff.git D:\opencode-session-handoff
cd D:\opencode-session-handoff
node scripts/install.mjs
```

`scripts/install.mjs` 会幂等地把本目录写入 `~/.config/opencode/opencode.json` 的 `plugins` 数组。OpenCode 会自动热重载并同时注册 `handoff.*` 工具与 `session-handoff` Skill（无需重启，或手动 `/reload`）。

## 提供的工具（Code Mode `tools.handoff.*`）

| 工具 | 用途 |
|---|---|
| `handoff.dispatch` | 派发 1..N 个并行会话（`model: "iiap/gpt-6.2-sol#medium"`、可选 `worktree`），自动附带禁 `question` 弹窗纪律并挂载事件监控（`watchMode: "each" \| "all"`） |
| `handoff.relay` | 向已有会话（ID 或标题关键词）传达消息，可选切模型与回报监控 |
| `handoff.replies` | 按「用户两次发问之间」为 1 轮，仅提取纯正文（默认紧凑 Markdown）；支持 `turns` 或确定范围 `fromTurn..toTurn`，并支持 `mode: "file"` 落盘后交给 `explore` 子代理总结，零上下文污染 |
| `handoff.list` | 按关键词/目录列出最近会话及当前模型 |
| `handoff.watch` | 对已有会话新增 / 查看 / 取消事件监控 |

## 独立 CLI（无插件时回退）

```powershell
node scripts/handoff.mjs list --query "收尾"
node scripts/handoff.mjs replies --session ses_xxx --turns 2
node scripts/handoff.mjs relay --session ses_xxx --text "同步内容"
node scripts/handoff.mjs dispatch --manifest tasks.json
```
