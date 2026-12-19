# opencode-session-handoff

OpenCode V2 跨会话插件和内置 Skill。用 OpenCode 原生 `@` 添加上下文，选 **Session Handoff**，直接说需求：

> 并行开两个会话，一个查首屏加载，一个查渲染开销。都只读，收齐后一起汇报。
>
> 把这个结论原样转给「项目收尾中枢」原会话，等它回复。
>
> 让 explore 总结「首屏加载」第 10 到 14 轮，只列结论和未决问题。

Skill 正文按需加载，工具交给 Code Mode 发现；OpenCode 可能预展示部分签名。无需额外命令或关键词监听。

## 简易安装

```powershell
git clone https://github.com/NAnD71/opencode-toolkit.git D:\opencode-toolkit
cd D:\opencode-toolkit\session-handoff
node scripts/install.mjs
```

`scripts/install.mjs` 会幂等地把本目录写入 `~/.config/opencode/opencode.json` 的 `plugins` 数组。OpenCode 会自动热重载并同时注册 `handoff.*` 工具与 `session-handoff` Skill（无需重启，或手动 `/reload`）。

V2.4 的插件上下文未提供分页历史，读取历史通过同一服务的 `opencode api` 完成。Windows 自动找桌面版 CLI，也可用 `OPENCODE_CLI` 指定可执行文件路径。

## 提供的工具（Code Mode `tools.handoff.*`）

| 工具 | 用途 |
|---|---|
| `handoff.dispatch` | 派发 1..N 个并行会话（`model: "iiap/gpt-6.2-sol#medium"`、可选 `worktree`），自动附带禁 `question` 弹窗纪律并挂载事件监控（`watchMode: "each" \| "all"`） |
| `handoff.relay` | 向已有会话（ID 或标题关键词）传达消息，可选切模型与回报监控 |
| `handoff.replies` | 默认仅正文；`turns` 取最近 N 轮，`fromTurn..toTurn` 指定闭区间，`mode: "file"` 只返回文件路径和统计 |
| `handoff.list` | 按关键词/目录列出最近会话及当前模型 |
| `handoff.watch` | 对已有会话新增 / 查看 / 取消事件监控 |

### 行为约定

- 关键词查最近 100 个会话；唯一完整标题优先。多选时返回候选，不切模型、不发送。只有明确要最新时才给 `relay` 传 `pickLatest:true`。较早会话直接用 ID。
- 轮次从 1 开始，按历史里每条 `user` 编号。工具、监控通知和压缩不拆轮；无正文保留位置，运行中的末轮暂不返回。指定越界范围会报错。临时文件在系统临时目录 `opencode/handoff-replies/`，默认每次生成独立快照，已有文件不覆盖。
- `watch` 在注册和恢复时检查状态，同时监听 `session.status`、`session.idle` 和执行成功、失败、中断事件。订阅断开后退避重连；仅有活跃监控时每 30 秒补查一次，处理跨目录事件遗漏、暂时读不到历史或通知投递失败。原目录重新加载后从插件存储恢复。移除最后一批或卸载插件会停止补查。
- 已空闲直接回报，派单和传达按提交的消息 ID 匹配。按目标轮的历史判定结果，紧邻失败的空成功不会覆盖失败；压缩中的临时空闲继续等待，`check-output` 表示结束时缺少完整正文，需核对交付物。插件只报告错误，不自动重发用户任务。
- 默认回报最多内联 1500 字符（整批回报时平分），长文附摘录和完整文件路径。`notifyMode:"file"` 省去摘录。监控回报为 synthetic 消息，不另起用户轮次。`watch({action:"list"})` 先补查并投递已完成批次，再返回待处理批次、读取错误 `retry` 和投递错误 `deliveryError`；`action:"remove"` 加 `watchID` 取消。

## 独立 CLI（无插件时回退）

```powershell
node scripts/handoff.mjs list --query "收尾"
node scripts/handoff.mjs replies --session ses_xxx --turns 2
node scripts/handoff.mjs relay --session ses_xxx --text "同步内容"
node scripts/handoff.mjs dispatch --manifest tasks.json
```
