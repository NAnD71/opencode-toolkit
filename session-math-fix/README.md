# Session Math Fix · 会话公式补渲染

针对 OpenCode Desktop 2.4.1（Electron）。按[仓库说明](../README.md#桌面插件)安装两个插件，或只将本目录的绝对路径加入全局 `opencode.json(c)` 的 `plugins` 数组，例如 `"D:/opencode-toolkit/session-math-fix"`。

插件在助手回复的 Markdown 段落完成后，用本地 KaTeX 补渲染公式。它也处理重新打开的历史回复，不改变消息原文或模型提示词。

- 识别 `\[ ... \]` 及丢失外层反斜杠的公式，包括独占一段的 `[ H ]`。
- 尝试修复单独一行的 `=` 被 Markdown 解释为一级标题、导致等式分成两段的情况。
- 跳过代码、链接及已渲染的公式。无法解析的表达式保留原样。

识别依赖渲染后的页面结构。普通方括号和数学公式有时无法区分；Markdown 已丢弃的信息也不一定能还原。可在桌面端插件设置中禁用插件以查看原始显示。

## 构建

仓库提供预构建的 `desktop.cjs`。修改 `plugin.cjs` 后，在本目录使用 Node.js 22 执行：

```sh
npm ci
npm run build
```

构建脚本将 [KaTeX](https://github.com/KaTeX/KaTeX) 和其 MIT 许可声明一起打包。样式和字体使用桌面端自带的 KaTeX 资源。
