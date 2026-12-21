import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import sharp from 'sharp'

// Fixed routing: neither prompts nor project configuration can set the API origin.
const origin = 'https://www.dogapi.cc'
const imageRedirects = new Set([301, 302, 303, 307, 308])
export const providers = ['iiap', 'iiap-cc', 'iiap-gmn']
export const models = ['gpt-image-2.5', 'banana3', 'gpt-image-2', 'gpt-image-2.6', 'gpt-image-2.6-flare', 'gpt-image-2.6-sunburst']
export const sizes = ['1024x1024', '1536x1024', '1024x1536']
export const qualities = ['low', 'medium', 'high', 'auto']
const formats = { jpeg: 'jpg', png: 'png', webp: 'webp' }
const limit = 48 * 1024 * 1024
const decoder = bytes => sharp(bytes, { limitInputPixels: 32_000_000, failOn: 'warning' })

class SafeError extends Error {}
function requireValue(ok, code) { if (!ok) throw new SafeError(code) }

async function readResponse(res) {
  if (!res.ok) {
    await res.body?.cancel()
    throw new SafeError(`HTTP_${res.status}`)
  }
  const chunks = []
  let total = 0
  for await (const chunk of res.body) {
    total += chunk.length
    requireValue(total <= limit, 'RESPONSE_TOO_LARGE')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function api(key, endpoint, body, signal) {
  const headers = { Authorization: `Bearer ${key}` }
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(body)
  }
  const res = await fetch(`${origin}/v1/${endpoint}`, {
    headers, method: body ? 'POST' : 'GET', body, redirect: 'error', signal,
  })
  const bytes = await readResponse(res)
  try { return JSON.parse(bytes.toString('utf8')) } catch { throw new SafeError('INVALID_JSON') }
}

// Ported from astr's run_imagegen.py: prefer inline bytes; never forward credentials to downloads.
async function imageBytes(item, signal) {
  const dataPrefix = /^data:image\/[\w+.-]+;base64,/i
  const inline = typeof item?.b64_json === 'string' && item.b64_json.trim()
  if (inline) return Buffer.from(inline.replace(dataPrefix, ''), 'base64')
  requireValue(typeof item?.url === 'string' && item.url.trim(), 'NO_IMAGE')
  if (dataPrefix.test(item.url)) return Buffer.from(item.url.replace(dataPrefix, ''), 'base64')
  // Storage providers can rotate domains. Validate each hop before making a new anonymous GET.
  let url, location = item.url
  for (let hops = 0; ; hops++) {
    try { url = new URL(location, url) } catch { throw new SafeError('INVALID_IMAGE_URL') }
    requireValue(url.protocol === 'https:' && !url.username && !url.password, 'INVALID_IMAGE_URL')
    const res = await fetch(url, {
      method: 'GET', credentials: 'omit', headers: { Accept: 'image/*' }, redirect: 'manual', signal,
    })
    if (!imageRedirects.has(res.status)) return readResponse(res)
    await res.body?.cancel()
    requireValue(hops < 4, 'TOO_MANY_IMAGE_REDIRECTS')
    location = res.headers.get('location')
    requireValue(location?.trim(), 'INVALID_IMAGE_REDIRECT')
  }
}

async function editBody(fields, images, directory, authorize) {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, String(v))
  for (const [i, name] of images.entries()) {
    const file = await realpath(path.resolve(directory, name))
    await authorize(file)
    const info = await stat(file)
    requireValue(info.isFile() && info.size <= 20 * 1024 * 1024, 'INVALID_REFERENCE_SIZE')
    const bytes = await readFile(file)
    const { format } = await decoder(bytes).metadata()
    requireValue(Object.hasOwn(formats, format), 'INVALID_REFERENCE_FORMAT')
    form.append(images.length === 1 ? 'image' : 'image[]', new Blob([bytes], { type: `image/${format}` }), `ref-${i + 1}.${formats[format]}`)
  }
  return form
}

export async function run(input, { keyFor, directory, authorize, abort }) {
  const start = Date.now()
  const { model = models[0], images = [], size = sizes[0], quality = 'low', prompt, name = 'image' } = input
  const provider = input.provider ?? (model === 'banana3' ? 'iiap' : 'iiap-cc')
  let stage = 'validate'
  try {
    requireValue(providers.includes(provider) && models.includes(model), 'INVALID_ROUTE')
    const timeout = AbortSignal.timeout(input.check ? 25000 : 300000)
    const signal = abort ? AbortSignal.any([timeout, abort]) : timeout
    stage = 'credential'
    const key = await keyFor(provider)
    requireValue(typeof key === 'string' && key.length > 0, 'NOT_CONNECTED')
    if (input.check) {
      stage = 'catalog'
      const { data } = await api(key, 'models', undefined, signal)
      return { provider, ok: true, models: models.filter(id => data.some(m => m.id === id)) }
    }
    stage = 'prepare'
    requireValue(typeof prompt === 'string' && prompt.trim() && prompt.length <= 24000, 'INVALID_PROMPT')
    requireValue(sizes.includes(size) && qualities.includes(quality), 'INVALID_OPTIONS')
    requireValue(Array.isArray(images) && images.length <= 4 && /^[\p{L}\p{N}_-]{1,64}$/u.test(name), 'INVALID_INPUT')
    const fields = { model, prompt, quality, size, n: 1 }
    if (images.length && model === 'gpt-image-2.5' && provider === 'iiap-cc') fields.response_format = 'b64_json'
    const body = images.length ? await editBody(fields, images, directory, authorize) : fields
    const root = await realpath(directory)
    let folder = root
    for (const part of ['output', 'imagegen']) {
      folder = path.join(folder, part)
      await mkdir(folder, { recursive: true })
      requireValue(path.relative(root, await realpath(folder)) === path.relative(root, folder), 'OUTPUT_LINK')
    }
    stage = 'submit'
    const result = await api(key, images.length ? 'images/edits' : 'images/generations', body, signal)
    stage = 'download'
    const bytes = await imageBytes(result?.data?.[0], signal)
    stage = 'decode'
    const img = decoder(bytes)
    const { format, width, height } = await img.metadata()
    requireValue(Object.hasOwn(formats, format), 'UNSUPPORTED_FORMAT')
    await img.stats() // force pixel decoding, not just a header check
    stage = 'save'
    const file = path.join(folder, `${name}-${randomUUID().slice(0, 12)}.${formats[format]}`)
    await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
    return { ok: true, provider, model, file, format, width, height, bytes: bytes.length, elapsedMs: Date.now() - start }
  } catch (e) {
    // Do not include raw HTTP bodies, error messages, URLs, headers or credential objects.
    const error = e instanceof SafeError ? e.message : ['AbortError', 'TimeoutError'].includes(e?.name) ? 'INTERRUPTED' : 'FAILED'
    return { ok: false, provider, stage, error, elapsedMs: Date.now() - start }
  }
}
