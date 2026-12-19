# @imagegen

```text
@imagegen 查一下 iiap 和 iiap-cc 现在有哪些生图模型
@imagegen 用 Banana3 画一个青釉小茶壶，浅色背景，方图
@imagegen 用 GPT Image 把 assets/cup.png 改成蓝色，保留原图轮廓和光影
```

工具 `imagegen.check` 只读模型列表，`imagegen.create` 每次提交一张。使用 OpenCode V2 的 `ctx.integration.connection` 在调用时解析当前账户，固定请求 `https://www.dogapi.cc/v1`；仅为配置到该站点的同名账户使用。通过 `/connect` 配置，密钥不进参数、文件或返回值。不自动切换账户或重试。默认 `iiap-cc/gpt-image-2.5`，白名单与尺寸见 [images.js](images.js)。

从 ASTR 的 `generate_kimi_comic_v2_image2.py` 和 `run_imagegen.py` 移植了参考图编辑、Base64/URL 响应处理；不沿用角色提示词、绝对路径、带签名 URL 的收据或 SDK 补丁。只下载同源 HTTPS 图片，不跟随跳转。Sharp 解码检查后保留原始字节，按实际格式写到会话目录的 `output/imagegen/`。非同源链接会被拒绝，已提交请求可能仍计费。

两种模型的方图文生图已实测；编辑、其他尺寸和其他模型取决于上游支持。详细使用见 [技能入口](skills/imagegen/SKILL.md)。
