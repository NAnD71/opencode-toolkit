import assert from "node:assert/strict"
import fs from "node:fs"
import test from "node:test"
import plugin from "../index.js"
import { readTurns, renderReplies } from "../lib/history.js"
import { SessionWatcher } from "../lib/watcher.js"

const user = id => ({ type: "user", id, text: "private prompt" })
const answer = text => ({ type: "assistant", content: [{ type: "text", text }] })
const idle = { busy: 1, idle: 2 }
const busy = { busy: 3, idle: 2 }

function history(messages) {
  return ({ order, type, cursor, limit }) => {
    const [direction, offset] = cursor ? cursor.split(":") : [order, 0]
    const values = messages.filter(m => !type || m.type === type)
    if (direction === "desc") values.reverse()
    const end = Number(offset) + limit
    return { data: values.slice(Number(offset), end), cursor: { next: `${direction}:${end}` } }
  }
}

test("history spans pages and compaction, retains empty boundaries and skips live tail", async () => {
  const messages = Array.from({ length: 205 }, (_, i) => [user(`u${i}`), answer(`a${i}`)]).flat()
  messages.push(user("empty"), { type: "compaction" }, user("end"), answer("first"),
    ...Array(60).fill({ type: "synthetic" }), answer("last"), user("active"), answer("partial"))
  const list = history(messages)
  const session = { id: "ses_1", time: busy }
  const latest = await readTurns(list, session)
  assert.equal(latest.totalTurns, 207)
  assert.equal(renderReplies(session, latest), "first\n\nlast")
  assert.deepEqual((await readTurns(list, session, { fromTurn: 206, toTurn: 206 })).turns, [{ turnIndex: 206, text: "" }])
  assert.deepEqual((await readTurns(list, session, { fromTurn: 1, toTurn: 2 })).turns.map(t => t.text), ["a0", "a1"])
  await assert.rejects(readTurns(list, session, { fromTurn: 1, toTurn: 208 }), /超出/)
  await assert.rejects(readTurns(list, session, { fromTurn: 5, toTurn: 2 }), /fromTurn/)
})

function fixture() {
  const db = new Map(), sent = [], tools = {}
  const sessions = { a: { id: "a", time: idle, title: "demo" }, b: { id: "b", time: busy, title: "demo (fork #1)" } }
  const messages = { a: [user("u1"), answer("first")], b: [user("u2"), answer("second")] }
  const ctx = {
    location: { directory: process.cwd() },
    storage: { get: key => structuredClone(db.get(key)), set: (key, value) => db.set(key, structuredClone(value)), remove: key => db.delete(key) },
    session: {
      get: async ({ sessionID }) => sessions[sessionID],
      list: async () => Object.values(sessions),
      message: { list: ({ sessionID, ...args }) => history(messages[sessionID])(args) },
      synthetic: async input => sent.push(input),
    },
    event: { subscribe: async function* () {} }, skill: { transform() {} },
    tool: { transform: apply => apply({ namespace() {}, add: tool => { tools[tool.name] = tool.execute } }) },
  }
  return { ctx, db, sent, sessions, messages, tools }
}

test("all restores the original completed reply, reports interruptions and drains once", async () => {
  const { ctx, sent, sessions, messages, db } = fixture()
  const watcher = new SessionWatcher(ctx)
  const targets = [{ sessionID: "a" }, { sessionID: "b" }]
  const added = await watcher.addBatch({ notifySessionID: "coord", mode: "all", targets })
  assert.deepEqual(added.targets.map(t => t.status), ["idle", "busy"])
  assert.equal(sent.length, 0)
  messages.a.push(user("extra"), answer("unrelated"))
  sessions.b.time = idle
  sessions.b.outcome = "interrupted"
  const restored = new SessionWatcher(ctx)
  await restored.restore()
  await restored.handleStatusEvent("b", "idle")
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /first[\s\S]*interrupted[\s\S]*second/)
  assert.doesNotMatch(sent[0].text, /unrelated|private prompt/)
  assert.equal(db.size, 0)
})

test("queued prompt ignores stale idle, then one bounded notification links to the full text", async t => {
  const { ctx, sent, messages } = fixture()
  const watcher = new SessionWatcher(ctx)
  await watcher.addBatch({ notifySessionID: "coord", targets: [{ sessionID: "a", promptID: "new" }] })
  assert.equal(sent.length, 0)
  const long = "x".repeat(3000) + "END"
  messages.a.push(user("new"), answer(long), user("extra"), answer("unrelated"))
  await Promise.all([watcher.handleStatusEvent("a", "idle"), watcher.handleStatusEvent("a", "idle")])
  assert.equal(sent.length, 1)
  const file = sent[0].text.split("\n").find(s => s.endsWith(".md"))
  t.after(() => fs.unlinkSync(file))
  assert.ok(sent[0].text.length < 700)
  assert.equal(fs.readFileSync(file, "utf8"), long)
})

test("failed notification survives reload with the same delivery ID", async () => {
  const { ctx, sent, db } = fixture()
  const watcher = new SessionWatcher(ctx)
  const send = ctx.session.synthetic
  let id
  ctx.session.synthetic = async input => { id = input.id; throw new Error("offline") }
  await watcher.addBatch({ notifySessionID: "coord", targets: [{ sessionID: "a" }] })
  assert.match(watcher.snapshot()[0].deliveryError, /offline/)
  ctx.session.synthetic = send
  await new SessionWatcher(ctx).restore()
  assert.equal(sent[0].id, id)
  assert.equal(db.size, 0)
})

test("lost events: reconcile new, busy and idle; retry delivery once with the same ID and stop the timer", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const { ctx, sessions, sent } = fixture()
  const watcher = new SessionWatcher(ctx)
  sessions.b.time = {}
  await watcher.addBatch({ notifySessionID: "coord", targets: [{ sessionID: "b", promptID: "u2" }] })
  const tick = async () => {
    t.mock.timers.tick(30_000)
    await watcher.tail
  }
  sessions.b.time = busy
  await tick()
  assert.equal(watcher.snapshot()[0].targets[0].status, "busy")
  sessions.b.time = idle
  const send = ctx.session.synthetic
  let id
  ctx.session.synthetic = async req => { id = req.id; throw new Error("offline") }
  await tick()
  assert.equal(watcher.snapshot()[0].deliveryError, "offline")
  ctx.session.synthetic = send
  await tick()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].id, id)
  assert.deepEqual(watcher.snapshot(), [])
  assert.equal(watcher.timer, undefined)
  await watcher.stop()
})

test("failed execution followed by empty success is attributed to its own prompt, even after a later success", async () => {
  const { ctx, messages, sent, sessions } = fixture()
  sessions.a.outcome = "succeeded"
  messages.a.push({ type: "idle", outcome: "failed", error: { type: "provider.content-filter", message: "Invalid prompt: details" } },
    { type: "idle", outcome: "succeeded" }, user("later"), answer("new reply"), { type: "idle", outcome: "succeeded" })
  const watcher = new SessionWatcher(ctx)
  await watcher.addBatch({ notifySessionID: "coord", targets: [{ sessionID: "a", promptID: "u1" }] })
  assert.match(sent[0].text, /failed \(Invalid prompt\)/)
  assert.doesNotMatch(sent[0].text, /new reply|details/)
  await watcher.stop()
})

test("execution events alone trigger delivery, racing idle events do not resend", async () => {
  const { ctx, messages, sessions, sent } = fixture()
  const watcher = new SessionWatcher(ctx)
  let finish
  const drained = new Promise(resolve => { finish = resolve })
  ctx.event.subscribe = async function* ({ types }) {
    await watcher.addBatch({ notifySessionID: "coord", targets: [{ sessionID: "b" }] })
    sessions.b.time = idle
    messages.b.push({ type: "idle", outcome: "interrupted" })
    for (const type of ["session.execution.interrupted", "session.idle", "session.status"]) {
      assert.ok(types.includes(type))
      yield { type, data: { sessionID: "b", status: { type: "idle" } } }
    }
    finish()
  }
  watcher.start()
  await drained
  await watcher.stop()
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /interrupted/)
})

test("read errors and a compaction idle stay pending until list reconciles the final turn", async () => {
  const { ctx, sent, tools, messages } = fixture()
  const stop = await plugin.setup(ctx)
  const list = ctx.session.message.list
  ctx.session.message.list = () => { throw new Error("transient") }
  const caller = { sessionID: "coord" }
  const added = JSON.parse((await tools.watch({ action: "add", sessions: ["demo"] }, caller)).content)
  assert.equal(added.targets[0].status, "retry")
  ctx.session.message.list = list
  messages.a.push({ type: "compaction" }, { type: "idle", outcome: "succeeded" })
  await tools.watch({ action: "list" }, caller)
  assert.equal(sent.length, 0)
  messages.a.push(answer("final reply"), { type: "idle", outcome: "succeeded" })
  await tools.watch({ action: "list" }, caller)
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /final reply/)
  await stop()
})

test("relay refuses ambiguous recipients before switching; partial dispatch still watches fast successes", async () => {
  const { ctx, sent, tools, sessions } = fixture()
  const caller = { sessionID: "coord" }
  const stop = await plugin.setup(ctx)
  let switched = false
  ctx.session.switchModel = async () => { switched = true }
  await assert.rejects(tools.relay({ session: "dem", text: "hello", model: "p/m" }, caller), /匹配 2/)
  assert.equal(switched, false)
  ctx.session.create = async ({ title }) => { if (title === "bad") throw new Error("failed"); return sessions.a }
  ctx.session.prompt = async () => ({ id: "u1" })
  const result = JSON.parse((await tools.dispatch({ tasks: [{ title: "demo", prompt: "a" }, { title: "bad", prompt: "b" }] }, caller)).content)
  assert.equal(result.failed[0].title, "bad")
  assert.equal(result.launched.length, 1)
  assert.equal(sent[0].sessionID, "coord")
  assert.match(sent[0].text, /first/)
  await stop()
})
