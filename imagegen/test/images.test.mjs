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

test('invalid links and invalid image data are rejected without another request', async t => {
  let count = 0
  const ctx = await fixture(t, () => Response.json({ data: [++count === 1 ? { url: 'file:///image' } : { b64_json: 'YWJj' }] }))
  assert.equal((await run({ prompt: 'test' }, ctx)).error, 'INVALID_IMAGE_URL')
  assert.equal((await run({ prompt: 'test' }, ctx)).stage, 'decode')
  assert.equal(count, 2)
})

test('three-reference GPT edit accepts signed storage response with one submission and anonymous download', async t => {
  const calls = []
  const signed = 'https://storage.example/images/result.jpg?signature=fixture%2Babc'
  const ctx = await fixture(t, (url, init) => {
    calls.push({ url: String(url), init })
    return calls.length === 1 ? Response.json({ data: [{ url: signed }] }) : new Response(jpeg)
  })
  const images = ['one.jpg', 'two.jpg', 'three.jpg']
  for (const file of images) await writeFile(path.join(ctx.directory, file), jpeg)
  const result = await run({ prompt: 'edit', size: '1024x1536', quality: 'high', images }, { ...ctx, authorize: async () => {} })
  assert.equal(result.ok, true)
  assert.deepEqual(calls.map(c => c.url), ['https://www.dogapi.cc/v1/images/edits', signed])
  const [submit, download] = calls.map(c => c.init)
  assert.equal(submit.body.get('response_format'), 'b64_json')
  assert.equal(submit.body.getAll('image[]').length, 3)
  assert.equal(download.credentials, 'omit')
  assert.deepEqual(download.headers, { Accept: 'image/*' })
  assert.equal(download.redirect, 'manual')
  assert.deepEqual(await readFile(result.file), jpeg)
  assert.ok(!JSON.stringify(result).includes('signature'))
})

test('inline image data wins over links and data URLs require no download', async t => {
  const data = 'data:image/jpeg;base64,' + jpeg.toString('base64')
  const responses = [{ b64_json: data, url: 'https://example.org' }, { url: data }]
  const calls = []
  const ctx = await fixture(t, (url, init) => {
    calls.push(init)
    return Response.json({ data: [responses.shift()] })
  })
  for (let i = 0; i < 2; i++) {
    const result = await run({ prompt: 'generate' }, ctx)
    assert.equal(result.ok, true)
    assert.deepEqual(await readFile(result.file), jpeg)
  }
  assert.equal(calls.length, 2)
  assert.ok(calls.every(call => !('response_format' in JSON.parse(call.body))))
})

test('rotating CDN domains and relative locations work across four anonymous redirects', async t => {
  const calls = []
  const redirects = ['../image', 'https://edge.example:8443/asset', '//other.example/base/', 'file.jpg?sig=test%2B123']
  const ctx = await fixture(t, (url, init) => {
    calls.push({ url: String(url), init })
    if (calls.length === 1) return Response.json({ data: [{ url: 'https://cdn.example/new/id?sig=start' }] })
    if (!redirects.length) return new Response(jpeg)
    return new Response(null, { status: [302, 307, 301, 308][calls.length - 2], headers: { location: redirects.shift() } })
  })
  const result = await run({ prompt: 'generate', model: 'banana3' }, ctx)
  assert.equal(result.ok, true)
  assert.deepEqual(calls.slice(1).map(c => c.url), ['https://cdn.example/new/id?sig=start', 'https://cdn.example/image',
    'https://edge.example:8443/asset', 'https://other.example/base/', 'https://other.example/base/file.jpg?sig=test%2B123'])
  for (const { init } of calls.slice(1)) {
    assert.equal(init.method, 'GET')
    assert.equal(init.credentials, 'omit')
    assert.deepEqual(init.headers, { Accept: 'image/*' })
    assert.equal(init.redirect, 'manual')
    assert.equal(init.body, undefined)
  }
})

test('invalid redirects and redirect loops stop without leaking links or resubmitting', async t => {
  let target, posts, gets
  const ctx = await fixture(t, (url, init) => {
    if (init.method === 'POST') {
      posts++
      return Response.json({ data: [{ url: 'https://storage.example/path?sig=private-value' }] })
    }
    gets++
    return new Response(null, { status: 303, headers: target ? { location: target } : {} })
  })
  for (const [location, error, count] of [
    ['https://user:private-value@cdn.example/path', 'INVALID_IMAGE_URL', 1],
    ['http://cdn.example/path', 'INVALID_IMAGE_URL', 1],
    ['', 'INVALID_IMAGE_REDIRECT', 1],
    ['/loop', 'TOO_MANY_IMAGE_REDIRECTS', 5],
  ]) {
    target = location
    posts = gets = 0
    const result = await run({ prompt: 'generate' }, ctx)
    assert.equal(result.stage, 'download')
    assert.equal(result.error, error)
    assert.doesNotMatch(JSON.stringify(result), /private-value|\/path|sig=|https?:/)
    assert.deepEqual([posts, gets], [1, count])
  }
})
