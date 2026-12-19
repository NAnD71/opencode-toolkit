import { models, providers, qualities, run, sizes } from './images.js'

export default {
  id: 'iiap-imagegen',
  async setup(ctx) {
    async function keyFor(provider) {
      const connection = await ctx.integration.connection.active(provider)
      if (!connection) return
      const resolved = await ctx.integration.connection.resolve(connection)
      return resolved?.key ?? resolved?.value?.key
    }
    function execute(check) {
      return async (input, context) => {
        const result = await run({ ...input, check }, {
          keyFor, directory: ctx.location.directory, abort: context.abort,
          authorize: file => ctx.permission.assert({
            sessionID: context.sessionID, agent: context.agent,
            source: { type: 'tool', messageID: context.messageID, id: context.id },
            action: 'read', resources: [file], save: [file],
          }),
        })
        return { content: JSON.stringify(result) }
      }
    }
    await ctx.tool.transform(editor => {
      const provider = { type: 'string', enum: providers }
      const options = { namespace: 'imagegen', codemode: true }
      editor.namespace({ name: 'imagegen', description: '本地 IIAP 生图和改图，按需加载 @imagegen。' })
      editor.add({ name: 'check', options, description: '只读检查指定账户列出的图片模型。',
        input: { type: 'object', properties: { provider }, required: ['provider'], additionalProperties: false }, execute: execute(true) })
      editor.add({ name: 'create', options, description: '生成或编辑一张图片，保存到当前项目 output/imagegen。调用可能计费。',
        input: { type: 'object', additionalProperties: false, required: ['prompt'], properties: {
          prompt: { type: 'string', minLength: 1, maxLength: 24000 },
          name: { type: 'string', description: '文件名前缀，仅字母、数字、中文、短横线和下划线。' },
          model: { type: 'string', enum: models }, provider,
          quality: { type: 'string', enum: qualities }, size: { type: 'string', enum: sizes },
          images: { type: 'array', maxItems: 4, items: { type: 'string' }, description: '用户指定的参考图路径，第一张为编辑主体。' },
        } }, execute: execute(false) })
    })
  },
}
