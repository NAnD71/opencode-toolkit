import { extractLatestTurns } from "./helpers.js"

const MAX_NOTIFY_REPLY_CHARS = 8000

function clip(text, maxChars = MAX_NOTIFY_REPLY_CHARS) {
  if (!text || text.length <= maxChars) return text || "(无文本回复)"
  return `${text.slice(0, maxChars)}\n\n...[已截断，共 ${text.length} 字符；调用 handoff.replies 可获取完整原文]`
}

/**
 * Event-driven watcher that tracks dispatched/watched sessions and notifies
 * the coordinator session when targets transition to idle.
 */
export class SessionWatcher {
  constructor({ fetchSession, fetchMessages, notifySession, onStateChange }) {
    this.fetchSession = fetchSession
    this.fetchMessages = fetchMessages
    this.notifySession = notifySession
    this.onStateChange = onStateChange
    this.batches = new Map() // batchID -> { id, notifySessionID, mode, targets: Map<sid, { title, label, done, reply, model, directory }> }
    this.sidToBatches = new Map() // sid -> Set<batchID>
    this.seq = 0
  }

  addBatch({ notifySessionID, mode = "each", targets }) {
    const id = `watch_${Date.now().toString(36)}_${++this.seq}`
    const targetMap = new Map()
    for (const t of targets) {
      targetMap.set(t.sessionID, {
        sessionID: t.sessionID,
        title: t.title || t.sessionID,
        label: t.label || t.title || t.sessionID,
        model: t.model || null,
        directory: t.directory || null,
        seenRunning: Boolean(t.expectRunning),
        done: false,
        reply: null,
        completedAt: null,
      })
      if (!this.sidToBatches.has(t.sessionID)) this.sidToBatches.set(t.sessionID, new Set())
      this.sidToBatches.get(t.sessionID).add(id)
    }
    const batch = { id, notifySessionID, mode, createdAt: Date.now(), targets: targetMap }
    this.batches.set(id, batch)
    this.onStateChange?.(this.snapshot())
    return id
  }

  removeBatch(batchID) {
    const batch = this.batches.get(batchID)
    if (!batch) return false
    for (const sid of batch.targets.keys()) {
      const set = this.sidToBatches.get(sid)
      if (set) {
        set.delete(batchID)
        if (set.size === 0) this.sidToBatches.delete(sid)
      }
    }
    this.batches.delete(batchID)
    this.onStateChange?.(this.snapshot())
    return true
  }

  snapshot() {
    const out = []
    for (const batch of this.batches.values()) {
      out.push({
        id: batch.id,
        notifySessionID: batch.notifySessionID,
        mode: batch.mode,
        createdAt: batch.createdAt,
        targets: [...batch.targets.values()].map((t) => ({
          sessionID: t.sessionID,
          title: t.title,
          done: t.done,
          seenRunning: t.seenRunning,
        })),
      })
    }
    return out
  }

  async handleStatusEvent(sessionID, statusType) {
    const batchIDs = this.sidToBatches.get(sessionID)
    if (!batchIDs || batchIDs.size === 0) return

    if (statusType === "running" || statusType === "busy") {
      for (const bid of batchIDs) {
        const entry = this.batches.get(bid)?.targets.get(sessionID)
        if (entry) entry.seenRunning = true
      }
      return
    }

    if (statusType !== "idle") return

    // Fetch latest turn once for this session
    let latestTurn = null
    let sessionInfo = null
    try {
      const [info, msgs] = await Promise.all([
        this.fetchSession(sessionID).catch(() => null),
        this.fetchMessages(sessionID),
      ])
      sessionInfo = info
      const { turns } = extractLatestTurns(msgs, { turns: 1, includeMeta: true })
      latestTurn = turns[0] ?? null
    } catch {
      latestTurn = null
    }

    const toNotify = []
    for (const bid of [...batchIDs]) {
      const batch = this.batches.get(bid)
      if (!batch) continue
      const entry = batch.targets.get(sessionID)
      if (!entry || entry.done) continue

      entry.done = true
      entry.completedAt = Date.now()
      entry.reply = latestTurn?.text ?? ""
      if (sessionInfo?.title) entry.title = sessionInfo.title
      if (latestTurn?.model) entry.model = latestTurn.model

      const allDone = [...batch.targets.values()].every((t) => t.done)
      if (batch.mode === "each") {
        toNotify.push({
          notifySessionID: batch.notifySessionID,
          text: this.formatSingleNotification(batch, entry, allDone),
        })
        if (allDone) this.removeBatch(bid)
      } else if (allDone) {
        toNotify.push({
          notifySessionID: batch.notifySessionID,
          text: this.formatBatchNotification(batch),
        })
        this.removeBatch(bid)
      }
    }

    this.onStateChange?.(this.snapshot())

    for (const item of toNotify) {
      if (item.notifySessionID) {
        await this.notifySession(item.notifySessionID, item.text)
      }
    }
  }

  formatSingleNotification(batch, entry, allDone) {
    const remaining = [...batch.targets.values()].filter((t) => !t.done).map((t) => `${t.title} (${t.sessionID})`)
    const modelStr = entry.model
      ? `${entry.model.providerID}/${entry.model.id}${entry.model.variant ? `#${entry.model.variant}` : ""}`
      : "default"
    const header = [
      `[handoff 监控回报] 会话已进入空闲：${entry.title}`,
      `- sessionID: \`${entry.sessionID}\``,
      `- model: \`${modelStr}\``,
      ...(entry.directory ? [`- directory: \`${entry.directory}\``] : []),
      `- batch: \`${batch.id}\` (${allDone ? "本批全部完成" : `剩余 ${remaining.length} 个运行中: ${remaining.join(", ")}`})`,
    ].join("\n")
    return `${header}\n\n### 最新完整回复\n${clip(entry.reply)}`
  }

  formatBatchNotification(batch) {
    const sections = [...batch.targets.values()].map((entry, idx) => {
      const modelStr = entry.model
        ? `${entry.model.providerID}/${entry.model.id}${entry.model.variant ? `#${entry.model.variant}` : ""}`
        : "default"
      return [
        `### ${idx + 1}. ${entry.title} (\`${entry.sessionID}\` · \`${modelStr}\`)`,
        clip(entry.reply, Math.floor(MAX_NOTIFY_REPLY_CHARS / Math.max(1, batch.targets.size))),
      ].join("\n")
    })
    return `[handoff 监控回报] 批次 \`${batch.id}\` 全部 ${batch.targets.size} 个会话均已完成：\n\n${sections.join("\n\n---\n\n")}`
  }
}
