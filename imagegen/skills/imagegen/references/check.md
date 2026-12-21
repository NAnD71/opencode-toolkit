# 只读诊断

`return await tools.imagegen.check({provider:'iiap'})` 查询该账户的已知图像模型。可选 `iiap-cc`、`iiap-gmn`。目录只说明列出，不保证一定能出图。没有模型时不要推断其他账户也不支持。

`credential` 或 HTTP 401/403：在 OpenCode 的 `/connect` 检查对应账户。`prepare`：检查参考图路径、类型、权限和文件名前缀。HTTP 400 检查参数；HTTP 503 检查模型与分组。`submit` 超时或 `download/decode/save` 失败时请求可能已计费，先报告状态，不自行重试。不得打印凭据、签名链接、完整响应或请求头。

下载不限域名。`download / INVALID_IMAGE_URL` 表示链接格式无效、不是 HTTPS 或含用户名和密码；`INVALID_IMAGE_REDIRECT` 表示跳转缺少地址，`TOO_MANY_IMAGE_REDIRECTS` 表示超过 4 次跳转。下载阶段的 HTTP 错误来自图片存储服务，不能直接推断为 API 凭据问题。
