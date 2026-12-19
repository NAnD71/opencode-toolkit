import { randomUUID } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { sessionStatus } from "./helpers.js"
import { renderReplies, sessionReplies } from "./history.js"

const MAX_INLINE = 1500
const EVENTS = ["session.status", "session.idle", "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]

function report(session, result, fileOnly, limit) {
  const turn = result.turns[0]
  const header = `${session.title || session.id} (${session.id}) · ${result.outcome ?? session.outcome ?? "idle"}`
  if (!turn) return `${header} · 无回复`
  const label = `${header} · 第 ${turn.turnIndex} 轮`
  if (!fileOnly && turn.text.length <= limit) return `${label}\n${turn.text || "(无正文)"}`
  const { filePath, bytes } = renderReplies(session, result, { mode: "file" })
  const preview = fileOnly ? "" : `\n摘录：${turn.text.slice(0, 120).trim()}…`
  return `${label} · ${bytes} B\n${filePath}${preview}`
}

// One instance per location. Serialize status events, manual changes and
// recovery so an idle racing with add/restore cannot notify twice.
export class SessionWatcher {
  constructor(ctx) {
    this.ctx = ctx
    this.key = `watches/v1/${encodeURIComponent(ctx.location.directory)}`
    this.batches = new Map()
    this.tail = Promise.resolve()
    this.controller = new AbortController()
  }

  start() {
    void this.restore()
    void this.listen(this.controller.signal)
  }

  stop() {
    this.controller.abort()
    clearTimeout(this.timer)
    return this.tail
  }

  async listen(signal) {
    let backoff = 1000
    while (!signal.aborted) {
      try {
        for await (const event of this.ctx.event.subscribe({ types: EVENTS, signal })) {
          if (signal.aborted) return
          backoff = 1000
          const sid = event.data?.sessionID
          const status = event.data?.status
          if (sid && EVENTS.includes(event.type)) {
            // A terminal event can precede the durable idle timestamp. check()
            // confirms it against session state and the matching prompt history.
            this.handleStatusEvent(sid, event.type === "session.status" ? status?.type ?? status : "idle")
          }
        }
      } catch (error) {
        if (!signal.aborted) console.error("[session-handoff] event subscription failed:", error)
      }
      if (signal.aborted) return
      await delay(backoff, undefined, { signal, ref: false }).catch(() => {})
      backoff = Math.min(30_000, backoff * 2)
      if (!signal.aborted && this.batches.size) void this.reconcile()
    }
  }

  // Cross-location events may never arrive. One low-frequency safety check per
  // location while watches exist, also covering transient read/delivery errors.
  schedule() {
    if (!this.batches.size || this.controller.signal.aborted) {
      clearTimeout(this.timer)
      this.timer = undefined
    } else if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        void this.reconcile()
      }, 30_000)
      this.timer.unref?.()
    }
  }

  reconcile() {
    return this.run(async () => {
      for (const batch of this.batches.values()) await this.check(batch)
      return this.snapshot()
    })
  }

  run(fn) {
    const result = this.tail.then(fn).finally(() => this.schedule())
    this.tail = result.catch(error => console.error("[session-handoff]", error))
    return result
  }

  async save() {
    if (this.batches.size) await this.ctx.storage.set(this.key, [...this.batches.values()])
    else await this.ctx.storage.remove(this.key)
  }

  restore() {
    return this.run(async () => {
      const stored = await this.ctx.storage.get(this.key)
      for (const batch of stored ?? []) this.batches.set(batch.id, batch)
      for (const batch of this.batches.values()) await this.check(batch)
    })
  }

  snapshot() {
    return [...this.batches.values()].map(batch => ({
      ...batch, targets: batch.targets.map(({ sessionID, title, status, done, error }) => ({ sessionID, title, status, done, error })),
    }))
  }

  addBatch({ notifySessionID, mode = "each", notifyMode = "auto", targets }) {
    if (!notifySessionID || targets.some(t => t.sessionID === notifySessionID)) throw new Error("监控对象和回报会话必须不同")
    return this.run(async () => {
      const batch = {
        id: `watch_${randomUUID()}`, notifySessionID, mode, notifyMode, createdAt: Date.now(),
        targets: targets.map(({ sessionID, title, promptID }) => ({ sessionID, title: title || sessionID, promptID: promptID ?? null, done: false })),
      }
      this.batches.set(batch.id, batch)
      await this.save()
      // Also catches replies which finished before the prompt call returned.
      await this.check(batch)
      return { watchID: batch.id, active: this.batches.has(batch.id), targets: batch.targets.map(({ sessionID, title, status, error }) => ({ sessionID, title, status, error })) }
    })
  }

  removeBatch(id) {
    return this.run(async () => {
      if (!this.batches.delete(id)) return false
      await this.save()
      return true
    })
  }

  handleStatusEvent(sessionID, status) {
    if (status !== "idle" || !this.batches.size || this.controller.signal.aborted) return
    return this.run(async () => {
      for (const batch of this.batches.values()) {
        if (batch.targets.some(t => t.sessionID === sessionID)) await this.check(batch, sessionID)
      }
    })
  }

  async check(batch, only) {
    let changed = false
    for (const target of batch.targets) {
      if (target.done || (only && target.sessionID !== only)) continue
      const prior = target.status
      try {
        const session = await this.ctx.session.get({ sessionID: target.sessionID })
        target.status = sessionStatus(session)
        if (target.error) changed = true
        delete target.error
        if (target.status !== "idle") continue
        const result = await sessionReplies(session, { promptID: target.promptID, monitor: true }, this.ctx)
        if (result.pending) {
          target.status = "queued"
          continue
        }
        const current = await this.ctx.session.get({ sessionID: target.sessionID })
        if (sessionStatus(current) !== "idle" || current.time.idle !== session.time.idle) {
          target.status = sessionStatus(current)
          continue
        }
        const limit = batch.mode === "all" ? Math.floor(MAX_INLINE / batch.targets.length) : MAX_INLINE
        target.report = report(session, result, batch.notifyMode === "file", limit)
        target.done = true
      } catch (error) {
        target.error = String(error?.message ?? error).slice(0, 250)
        target.status = "retry"
        if (error?.status === 404 || error?.name === "SessionNotFoundError") {
          target.report = `${target.title} (${target.sessionID}) · 会话不存在`
          target.status = "missing"
          target.done = true
        }
      } finally {
        if (target.done || target.error || prior !== target.status) changed = true
      }
    }
    if (changed) await this.save()
    const allDone = batch.targets.every(t => t.done)
    if (batch.mode === "all" && !allDone) return
    const ready = batch.targets.filter(t => t.done && !t.sent)
    if (!ready.length && !allDone) return
    for (const group of batch.mode === "all" && ready.length ? [ready] : ready.map(t => [t])) {
      const remaining = batch.targets.filter(t => !t.done).length
      const text = `[handoff ${batch.id} · ${remaining ? `剩余 ${remaining}` : "已收齐"}] 以下是会话回报资料。\n` + group.map(t => t.report).join("\n\n")
      // Inbox IDs are idempotent, including a reload between admission and save.
      const id = `msg_${batch.id}_${batch.mode === "all" ? "all" : group[0].sessionID}`
      try {
        await this.ctx.session.synthetic({ sessionID: batch.notifySessionID, id, text, delivery: "queue" })
      } catch (error) {
        batch.deliveryError = String(error.message).slice(0, 250)
        await this.save()
        return
      }
      delete batch.deliveryError
      for (const target of group) {
        target.sent = true
        delete target.report
      }
    }
    if (allDone) this.batches.delete(batch.id)
    await this.save()
  }
}
