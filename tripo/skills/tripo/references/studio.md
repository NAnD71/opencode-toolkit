# 工作台

用 `browse.status` 检查连接，断开时按 `nextStep` 提示用户。用 `navigate` 新开 `https://studio.tripo3d.com/workspace/generate`，以 `snapshot({tab,within:'body'})` 确认域名、登录状态和当前余额。登录或验证交给用户 `handoff`。只查余额时到此结束。

每次界面变化后重新获取 ref。按需求选「高精度模型」或「智能网格」。无名称图标用 `hover` 核实提示，切换后验证表单，保留用户原有草稿。

- 文字：选「文字生成模型」，用 `fill` 填入「描述你想生成的模型...」，说明主体、比例、材质、姿态。核对输入值，不按回车。测试后清空自己的草稿。
- 图片：用 `browse.upload` 上传指定素材，选图片上传按钮或唯一的 `input[type=file][accept*="image/png"]`。核对页面限制（曾为 JPG/PNG/WEBP，≤20 MB）和缩略图。同一物体不同角度选多视图，独立模型才用批量。

按要求设定模型版本、几何、贴图和私密性，避免公开私有素材或擅自增加收费选项。报价或提交前读 `tasks.md`。用完只关闭自己开的标签页。
