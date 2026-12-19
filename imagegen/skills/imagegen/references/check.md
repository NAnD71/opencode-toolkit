# 只读诊断

`return await tools.imagegen.check({provider:'iiap'})` 查询该账户的已知图像模型。可选 `iiap-cc`、`iiap-gmn`。目录只说明列出，不保证一定能出图。没有模型时不要推断其他账户也不支持。

`credential` 或 HTTP 401/403：在 OpenCode 的 `/connect` 检查对应账户。`prepare`：检查参考图路径、类型、权限和文件名前缀。HTTP 400 检查参数；HTTP 503 检查模型与分组。`submit` 超时或 `download/decode/save` 失败时请求可能已计费，先报告状态，不自行重试。不得打印凭据、签名链接、完整响应或请求头。
