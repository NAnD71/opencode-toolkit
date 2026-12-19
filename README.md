# OpenCode Toolkit

OpenCode V2 的个人工具集。每个一级目录独立维护，仓库不包含本机配置、凭据或生成作品。

| 项目 | 入口 | 用途 |
| --- | --- | --- |
| [session-handoff](session-handoff/README.md) | `@session-handoff` | 跨会话协作、监控、收取回复 |
| [imagegen](imagegen/README.md) | `@imagegen` | IIAP 文生图和参考图编辑 |
| [tripo](tripo/skills/tripo/SKILL.md) | `@tripo` | 国内 Studio 订阅，需独立安装并配对 `browse` |
| [session-scroll-memory](session-scroll-memory/README.md) | 桌面插件 | 切回会话时恢复阅读位置，滚到底部时继续跟随新回复 |
| [session-math-fix](session-math-fix/README.md) | 桌面插件 | 补渲染遗漏的 LaTeX 公式，处理被 Markdown 拆开的等式 |

## 安装与更新

### 桌面插件

适用于 **OpenCode Desktop 2.4.1（Electron）**，依赖该版本的 GUI 插件接口和页面结构。使用 `plugin.toml` 的新版桌面端不加载这两个 `.cjs` 入口。滚动插件另有[实验性原生版本](session-scroll-memory/README.md#原生版本)。

```powershell
git clone https://github.com/NAnD71/opencode-toolkit.git D:\opencode-toolkit
cd D:\opencode-toolkit
node install.mjs --desktop
```

此命令只注册两个桌面插件，使用仓库中的预构建文件，无需 `npm install`。若 `~/.config/opencode/plugins/` 已有同名目录，安装器会跳过该插件，原有副本不会随仓库更新。只想安装一个插件或使用 JSONC 时，按各插件的说明手动添加目录。

已注册仓库目录的用户可通过 `git pull --ff-only` 更新，在桌面端插件设置中重新加载。卸载时从全局 `opencode.json` 的 `plugins` 中移除对应路径。

### 会话协作、生图和 Tripo

```powershell
git clone https://github.com/NAnD71/opencode-toolkit.git D:\opencode-toolkit
cd D:\opencode-toolkit
npm ci --prefix imagegen
node install.mjs
```

需要 Node.js 22、OpenCode V2。安装器向用户的全局 `opencode.json` 注册本地目录，支持重复运行。更新后在仓库根目录执行 `git pull --ff-only`，再重复后两条命令。若会话未自动刷新，使用 `/reload`。

手动配置或使用 JSONC 时，将 `session-handoff`、`imagegen` 的绝对目录加入 `plugins`，将 `tripo/skills`、`imagegen/skills` 的绝对目录加入 `skills`。从原仓库迁移时替换旧插件路径，不要重复加载。卸载只需移除这四个条目。

## 开发

在对应项目目录执行 `npm test`。生图测试只用模拟响应和内存图片，不需联网和密钥。添加工具时使用独立一级目录，入口文档放在 `skills/<id>/SKILL.md`，按需文档放在其 `references/`，并更新安装器。

## 许可

本仓库的原创代码及文档采用 [MIT 许可](LICENSE)。`session-math-fix` 内含 KaTeX，版权及 MIT 许可声明保留在[构建文件](session-math-fix/desktop.cjs)开头。
