# Session Scroll Memory · 会话阅读位置记忆

在同一个窗口从会话 A 切到 B 再返回时，尝试恢复 A 的阅读位置。滚回底部后，后续消息仍由桌面端自动跟随。位置只保存在窗口内存中，关闭窗口后清空。

## 安装

针对 OpenCode Desktop 2.4.1（Electron）。按[仓库说明](../README.md#桌面插件)安装两个插件，或只将本目录的绝对路径加入全局 `opencode.json(c)` 的 `plugins` 数组，例如 `"D:/opencode-toolkit/session-scroll-memory"`。插件无需编译。

`desktop.cjs` 按服务器和会话分开记录可见行及其偏移。目标行还没加载时先尝试恢复滚动距离。历史记录分批加载、窗口宽度变化或代码块展开时，位置可能有偏差。手动滚动会中止自动定位。

## 原生版本

`plugin.toml` 和 `init.js` 是面向原生 GUI 协议 1.15+ 的实验性实现，仅定位到消息，未在原生桌面端实测。测试时将这两个文件单独放入 `~/.config/opencode/plugins/session-scroll-memory/`，该目录中不要包含 Electron 版 `package.json`。两种实现只选择一种。
