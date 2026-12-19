import { randomUUID } from "node:crypto"
import { sessionStatus } from "./helpers.js"
import { renderReplies, sessionReplies } from "./history.js"

const MAX_INLINE = 1500

function report(session, result, fileOnly, limit) {
  const turn = result.turns[0]
  const header = `${session.title || session.id} (${session.id}) · ${session.outcome ?? "idle"}`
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
  }

  run(fn) {
    const result = this.tail.then(fn)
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
    if (status !== "idle" || !this.batches.size) return
    return this.run(async () => {
      for (const batch of this.batches.values()) {
        if (batch.targets.some(t => t.sessionID === sessionID)) await this.check(batch, sessionID)
      }
    })
  }

  async check(batch, only) {
    for (const target of batch.targets) {
      if (target.done || (only && target.sessionID !== only)) continue
      try {
        const session = await this.ctx.session.get({ sessionID: target.sessionID })
        target.status = sessionStatus(session)
        delete target.error
        if (target.status !== "idle") continue
        const result = await sessionReplies(session, { promptID: target.promptID }, this.ctx)
        if (result.pending) {
          target.status = "queued"
          continue
        }
        const limit = batch.mode === "all" ? Math.floor(MAX_INLINE / batch.targets.length) : MAX_INLINE
        target.report = report(session, result, batch.notifyMode === "file", limit)
        target.done = true
      } catch (error) {
        target.error = String(error.message).slice(0, 250)
        target.report = `${target.title} (${target.sessionID}) · 无法读取回报：${target.error}`
        target.done = true
      }
    }
    await this.save()
    const allDone = batch.targets.every(t => t.done)
    if (batch.mode === "all" && !allDone) return
    const ready = batch.targets.filter(t => t.done && !t.sent)
    for (const group of batch.mode === "all" ? [ready] : ready.map(t => [t])) {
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
