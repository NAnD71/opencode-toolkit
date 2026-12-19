# 生成与编辑

在当前会话项目 `output/imagegen/` 下保存，每次生成独立文件。`name` 仅写简短前缀，如 `陶瓷茶壶`；不要加扩展名。按实际返回格式交付，尺寸可能与请求不同。

```js
return await tools.imagegen.create({
  model: 'gpt-image-2.5', name: '春日海报', size: '1024x1536', quality: 'high',
  images: ['assets/original.png', 'assets/style.jpg'],
  prompt: '保留图一主体的轮廓、位置和文字，只参考图二的水彩笔触，背景改为暖白。'
})
```

纯文生图省略 `images`。仅上传用户指定的本地 PNG/JPEG/WebP，最多 4 张，每张 ≤20 MiB。图一是编辑主体，其他图的用途逐一写明。尺寸：方图 `1024x1024`、横图 `1536x1024`、竖图 `1024x1536`。默认方图、`low`，可选 `medium`、`high`、`auto`。不同模型对编辑、质量和尺寸的支持可能不同。

多张按用户要求逐张生成；一次调用只出一张。若还要转 3D，先核对图片，再加载 `tripo`，按其独立预算规则执行。
