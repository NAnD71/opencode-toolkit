---
name: Session Handoff
description: Dispatch single or parallel OpenCode sessions with explicit provider/model/reasoning effort and event-driven monitoring, relay messages to existing sessions, and retrieve latest N complete assistant replies.
---

# Session Handoff Workflow

Use this skill whenever the user asks to:
1. **派单并监控**："派 xx 会话，用 xx 供应商的 xx 模型 xx 思考强度，做 xx / 并行做 xx，然后监控"
2. **跨会话传达**："传达给 xx 会话 ..."
3. **收完整回复**："收 xx 会话的最新 x 轮完整回复"

## 1. 先查模型精确 ID（涉及指定供应商/模型/思考强度时）

永远先在 Code Mode 查精确 `providerID/modelID#variant`，不要凭记忆猜：

```js
const m = await tools.opencode.models({ query: "6.2" })
return m
```

## 2. 派单 + 自动监控（单路或并行多路）

优先调用插件工具 `tools.handoff.dispatch`（自动附加「严禁 `question` 弹窗」纪律，并通过 `session.status` 事件实时监控，目标空闲时自动带最新完整回复回推给当前主会话，无需轮询）：

```js
return await tools.handoff.dispatch({
  watch: true,
  watchMode: "each", // "each"=每完成一个立即回报；"all"=整批全部完成再汇总回报
  tasks: [
    {
      title: "W45-A: 修复渲染问题",
      model: "iiap/gpt-6.2-sol#medium", // 或拆写 providerID / modelID / variant
      agent: "build",
      directory: "D:/enigmap",
      // 需要隔离分支时传 worktree（自动建分支 + node_modules junction，绝不 junction resource-mca）
      // worktree: { repo: "D:/enigmap", branch: "feat/w45-a", path: "D:/wt-w45-a", copyPaths: ["build/wasm"] },
      prompt: "自包含任务书...",
    },
  ],
})
```

- 派完即结束本轮等待事件推回，**不要 sleep 或循环轮询**。
- 可随时用 `await tools.handoff.watch({ action: "list" })` 查看监控中的批次，或 `{ action: "remove", watchID }` 取消。

## 3. 传达给已有会话

```js
return await tools.handoff.relay({
  session: "项目收尾中枢", // 支持精确 ses_... ID 或标题/目录关键词
  text: "现状同步：...",
  // model: "iiap/gpt-6.2-sol#medium", // 可选：传达前切换模型
  // watch: true,                      // 可选：等对方回完自动回报
})
```

- **定时/延迟传达**（如"5 分钟后再提醒 xx 会话"）或跨服务重启的持久任务，改用 `tools.automation.create`：

```js
return await tools.automation.create({
  name: "relay-later",
  trigger: { type: "at", at: "in 5 minutes" },
  action: { type: "prompt", to: { session: "ses_..." }, prompt: "..." },
})
```

## 4. 收取某会话最新 x 轮完整回复（低冗余 + 支持交由 explore 总结）

- **轮次定义**：**用户两次真实发问（`type === "user"`）之间的全部助手正文**为一轮完整回复（默认只提取正文，自动剥离思考链、工具调用与元信息噪声，输出紧凑 Markdown）。
- **直接读取（1–2 轮简短回复）**：

```js
return await tools.handoff.replies({
  session: "项目收尾中枢", // 精确 ses_... ID 或关键词；不确定时先调 tools.handoff.list({ query })
  turns: 2,               // 最新 2 轮完整回复；或传 fromTurn/toTurn 指定确定范围
})
```

- **大范围 / 长回复零污染模式（推荐交给 `explore` 总结）**：
  先用 `mode: "file"` 把确定轮次范围程序化落盘到临时 `.md` 文件（主会话只收到 `filePath` + 字节/行数元数据，不灌入正文），再派 `explore` 子代理读该文件做总结：

```js
return await tools.handoff.replies({
  session: "项目收尾中枢",
  turns: 5,       // 或 fromTurn: 10, toTurn: 14
  mode: "file",   // 落盘至 %TEMP%/opencode/handoff-replies/<sid>-turns-<from>-<to>.md
})
```

## 5. CLI 回退（无插件或脚本批处理时）

同仓附带零依赖 CLI `scripts/handoff.mjs`（底层走 `opencode api`）：

```powershell
node D:/opencode-session-handoff/scripts/handoff.mjs list --query "收尾"
node D:/opencode-session-handoff/scripts/handoff.mjs replies --session ses_xxx --turns 2
node D:/opencode-session-handoff/scripts/handoff.mjs relay --session ses_xxx --text "同步内容"
node D:/opencode-session-handoff/scripts/handoff.mjs dispatch --manifest tasks.json
```
