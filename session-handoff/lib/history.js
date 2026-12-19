import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { extractLatestTurns, formatTurnsMarkdown, sessionStatus } from "./helpers.js"

const run = promisify(execFile)
const desktop = path.join(process.env.LOCALAPPDATA ?? "", "Programs/ai.opencode.desktop/resources/opencode-cli.exe")
export const CLI = process.env.OPENCODE_CLI || (process.platform === "win32" && fs.existsSync(desktop) ? desktop : "opencode")

// V2.4 exposes message.list on the service but not on plugin SessionContext.
export async function sessionReplies(session, options, ctx) {
  const sessionID = session.id
  return readTurns(async args => {
    if (ctx?.session.message?.list) return ctx.session.message.list({ sessionID, ...args })
    const url = `/api/session/${encodeURIComponent(sessionID)}/message?${new URLSearchParams(args)}`
    const { stdout } = await run(CLI, ["api", "get", url], { maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 30_000 })
    return JSON.parse(stdout)
  }, session, options)
}

// The active model context starts at the last compaction. Only the message
// history has stable user boundaries across compactions and forks.
async function* pages(list, order, type) {
  let cursor
  const limit = type ? 200 : 50
  do {
    const page = await list({ ...(cursor ? { cursor } : { order }), ...(type ? { type } : {}), limit })
    if (!page.data.length) break
    yield page.data
    if (page.data.length < limit) break
    if (cursor && page.cursor?.next === cursor) throw new Error("Message cursor did not advance")
    cursor = page.cursor?.next
  } while (cursor)
}

export async function readTurns(list, session, options = {}) {
  const { turns = 1, fromTurn, toTurn, promptID } = options
  for (const n of [turns, fromTurn, toTurn]) {
    if (n !== undefined && (!Number.isSafeInteger(n) || n < 1)) throw new Error("轮次必须为正整数")
  }
  if (fromTurn > toTurn) throw new Error("fromTurn 不能大于 toTurn")
  const ids = []
  for await (const page of pages(list, "asc", "user")) ids.push(...page.map(m => m.id))
  const busy = sessionStatus(session) === "busy"
  const totalTurns = Math.max(0, ids.length - Number(busy))
  const index = promptID ? ids.indexOf(promptID) + 1 : null
  if (promptID && (!index || index > totalTurns)) return { pending: true, totalTurns, turns: [] }
  const end = index ?? toTurn ?? totalTurns
  const start = index ?? fromTurn ?? (toTurn ? 1 : Math.max(1, end - turns + 1))
  if (end > totalTurns || (fromTurn && start > totalTurns)) {
    throw new Error(`指定范围超出已结束的 ${totalTurns} 轮${busy ? "（最后一轮仍在运行）" : ""}`)
  }
  if (!end) return { totalTurns, turns: [] }

  // Start from the closer end. Keep only requested messages; never send tool
  // output or earlier turns through Code Mode just to find a boundary.
  const reverse = ids.length - end <= start - 1
  const left = ids[start - 1], right = ids[end]
  const selected = []
  let inside = reverse && !right
  outer: for await (const page of pages(list, reverse ? "desc" : "asc")) {
    for (const m of page) {
      if (m.type === "user") {
        if (m.id === right) {
          if (!reverse) break outer
          inside = true
          continue
        }
        if (m.id === left) inside = true
      }
      if (!inside) continue
      if (m.type === "user" || (options.monitor && ["idle", "compaction", "synthetic", "shell"].includes(m.type))) selected.push(m)
      if (m.type === "assistant") selected.push({ ...m, content: m.content.filter(p =>
        p.type === "text" || (options.includeTools && p.type === "tool") || (options.includeReasoning && p.type === "reasoning")) })
      if (reverse && m.id === left) break outer
    }
  }
  if (reverse) selected.reverse()
  const result = extractLatestTurns(selected, { ...options, fromTurn: undefined, toTurn: undefined, turns: end - start + 1 })
  if (result.totalTurns !== end - start + 1 || selected[0]?.id !== left || selected.filter(m => m.type === "user").at(-1)?.id !== ids[end - 1]) {
    throw new Error("读取期间会话历史发生变化，请重试")
  }
  const reply = { totalTurns, turns: result.turns.map(t => ({ ...t, turnIndex: t.turnIndex + start - 1 })) }
  if (options.monitor) {
    // Only inspect the requested turn, not the outcome of a later queued prompt.
    const last = selected.at(-1)
    if (last.type === "idle") {
      let i = selected.length - 1
      // A failed execution may be followed immediately by an empty success.
      // Never cross an assistant message, synthetic input or turn boundary.
      while (selected[i].outcome === "succeeded" && selected[i - 1]?.type === "idle") i--
      const terminal = selected[i]
      const previous = selected[i - 1]
      reply.outcome = terminal.outcome
      if (terminal.outcome === "succeeded") {
        if (previous?.type === "compaction") reply.pending = true
        else if (previous?.type !== "assistant" || (previous.finish && previous.finish !== "stop") ||
          !previous.content.some(p => p.type === "text" && p.text?.trim())) reply.outcome = "check-output"
      }
      if (terminal.outcome === "failed" && terminal.error?.type === "provider.content-filter" && /^invalid prompt\b/i.test(terminal.error.message)) {
        reply.outcome = "failed (Invalid prompt)"
      }
    } else if (last.type === "compaction") reply.pending = true
  }
  return reply
}

export function renderReplies(session, result, { format = "markdown", mode, outputFile } = {}) {
  const { totalTurns, turns } = result
  const info = { sessionID: session.id, title: session.title, totalTurns, returnedTurns: turns.length }
  const payload = format === "json" ? JSON.stringify({ ...info, turns }) : formatTurnsMarkdown({ ...info, turns })
  if (mode !== "file") return payload
  const range = turns.length ? [turns[0].turnIndex, turns.at(-1).turnIndex] : null
  const name = `${session.id}-${range?.join("-") ?? "empty"}-${randomUUID()}.${format === "json" ? "json" : "md"}`
  const filePath = outputFile ? path.resolve(outputFile) : path.join(os.tmpdir(), "opencode", "handoff-replies", name)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, payload, { mode: 0o600, flag: "wx" })
  return { ...info, range, filePath, bytes: Buffer.byteLength(payload), lines: payload.split("\n").length }
}
