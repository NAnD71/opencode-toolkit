import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import sharp from 'sharp'
import { run } from '../images.js'

const fakeKey = 'fixture-value-never-return'
async function fixture(t, fetch) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'imagegen-'))
  t.after(() => rm(directory, { force: true, recursive: true }))
  t.mock.method(globalThis, 'fetch', fetch)
  return { directory, keyFor: async () => fakeKey }
}
const jpeg = await sharp({ create: { width: 19, height: 27, channels: 3, background: 'teal' } }).jpeg().toBuffer()

test('banana3 saves actual JPEG dimensions, preserves bytes and never overwrites', async t => {
  const ctx = await fixture(t, (url, req) => {
    assert.equal(url, 'https://www.dogapi.cc/v1/images/generations')
    assert.equal(JSON.parse(req.body).model, 'banana3')
    assert.equal(req.redirect, 'error')
    return Response.json({ data: [{ b64_json: jpeg.toString('base64') }] })
  })
  const input = { prompt: 'test', model: 'banana3', name: '茶壶' }
  const a = await run(input, ctx), b = await run(input, ctx)
  assert.equal(a.provider, 'iiap')
  assert.deepEqual([a.width, a.height], [19, 27])
  assert.match(a.file, /茶壶-.*\.jpg$/)
  assert.notEqual(a.file, b.file)
  assert.deepEqual(await readFile(a.file), jpeg)
})

test('reference edit checks read permission and sends multipart without forwarding auth on download', async t => {
  const ctx = await fixture(t, (url, req) => {
    if (typeof url === 'string') {
      assert.ok(url.endsWith('/images/edits'))
      assert.equal(req.body.get('image').type, 'image/jpeg')
      assert.equal(req.body.get('model'), 'gpt-image-2.5')
      return Response.json({ data: [{ url: 'https://www.dogapi.cc/output' }] })
    }
    assert.equal(req.headers.Authorization, undefined)
    return new Response(jpeg)
  })
  const file = path.join(ctx.directory, 'ref.jpg')
  await writeFile(file, jpeg)
  const checked = []
  const result = await run({ images: ['ref.jpg'], prompt: 'edit' }, { ...ctx, authorize: f => checked.push(f) })
  assert.equal(result.ok, true)
  assert.equal(result.provider, 'iiap-cc')
  assert.deepEqual(checked, [file])
})

test('only allowlisted models are visible, including when errors contain sensitive material', async t => {
  const ctx = await fixture(t, (url) => {
    if (url.endsWith('/models')) return Response.json({ data: [{ id: fakeKey }, { id: 'banana3' }] })
    return new Response(fakeKey, { status: 503 })
  })
  assert.deepEqual((await run({ check: true, provider: 'iiap' }, ctx)).models, ['banana3'])
  const failed = await run({ prompt: 'test' }, ctx)
  assert.equal(failed.error, 'HTTP_503')
  assert.ok(!JSON.stringify(failed).includes(fakeKey))
  ctx.keyFor = async () => { throw new Error(fakeKey) }
  assert.ok(!JSON.stringify(await run({ check: true }, ctx)).includes(fakeKey))
})

test('untrusted links and invalid image data are rejected without another request', async t => {
  let count = 0
  const ctx = await fixture(t, () => Response.json({ data: [++count === 1 ? { url: 'https://example.org/file' } : { b64_json: 'YWJj' }] }))
  assert.equal((await run({ prompt: 'test' }, ctx)).error, 'UNTRUSTED_IMAGE_HOST')
  assert.equal((await run({ prompt: 'test' }, ctx)).stage, 'decode')
  assert.equal(count, 2)
})
