---
name: imagegen
description: 用本机 IIAP 的 GPT Image 或 Banana3 生图、改图、融合参考图，或检查可用图像模型。
---

在 Code Mode 用 `search({namespace:'imagegen'})` 查看工具。按用户指定的模型和张数执行，未指定时默认 `gpt-image-2.5` 一张。`banana3` 自动走 `iiap`，GPT Image 走 `iiap-cc`。无需传入密钥。

- 新图：`tools.imagegen.create({prompt, name})`，提示词写明主体、构图、风格和必要文字。
- 有参考图、指定比例或质量时读 [创作参数](references/create.md)。
- 只查可用性、遇到失败时读 [诊断](references/check.md)。不要自动重投或换账户。

成功后用 `read` 检查成图，交付实际文件路径和尺寸。仅在用户要求制作时提交，询价或讨论不出图。
