import { execFileSync, execSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export const NO_POPUP_RULE =
  "\n\n## 交互纪律（强制）\n- **严禁调用 `question` 结构化弹窗工具**；若遇到文件边界或方案取舍需要确认，直接以纯文本简明列出问题与推荐方案并停下等待回复输入。\n"

/**
 * Parse a model specification from either:
 *   - string: "providerID/modelID" or "providerID/modelID#variant"
 *   - object: { providerID, modelID | id, variant? }
 */
export function parseModelSpec(input) {
  if (!input) return undefined
  if (typeof input === "string") {
    const trimmed = input.trim()
    if (!trimmed) return undefined
    const [base, variant] = trimmed.split("#")
    const slash = base.indexOf("/")
    if (slash <= 0 || slash === base.length - 1) {
      throw new Error(`Invalid model spec "${input}". Expected "providerID/modelID" or "providerID/modelID#variant".`)
    }
    const providerID = base.slice(0, slash).trim()
    const id = base.slice(slash + 1).trim()
    return variant?.trim()
      ? { providerID, id, variant: variant.trim() }
      : { providerID, id }
  }
  if (typeof input === "object") {
    const providerID = String(input.providerID ?? "").trim()
    const id = String(input.id ?? input.modelID ?? "").trim()
    const variant = input.variant !== undefined && input.variant !== null ? String(input.variant).trim() : ""
    if (!providerID || !id) {
      throw new Error("Model object requires both providerID and id (or modelID).")
    }
    return variant ? { providerID, id, variant } : { providerID, id }
  }
  throw new Error("Unsupported model specification.")
}

/**
 * Append the no-popup rule unless already present or explicitly allowed.
 */
export function preparePromptText(rawPrompt, { allowQuestion = false } = {}) {
  const text = String(rawPrompt ?? "")
  if (allowQuestion || text.includes("严禁调用 `question`")) return text
  return text + NO_POPUP_RULE
}

/**
 * Optionally prepare a git worktree with Windows node_modules junction and copied build artifacts.
 * Never junctions user data directories like resource-mca.
 */
export function prepareWorktree(spec) {
  const repo = path.resolve(spec.repo)
  const targetDir = path.resolve(spec.path)
  const branch = spec.branch
  const baseBranch = spec.baseBranch || "main"

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(path.dirname(targetDir), { recursive: true })
    execFileSync(
      "git",
      ["--no-pager", "-C", repo, "worktree", "add", "-b", branch, targetDir, baseBranch],
      { stdio: "pipe" },
    )
  }

  if (spec.junctionNodeModules !== false) {
    const srcNm = path.join(repo, "node_modules")
    const dstNm = path.join(targetDir, "node_modules")
    if (fs.existsSync(srcNm) && !fs.existsSync(dstNm)) {
      if (process.platform === "win32") {
        execSync(`cmd /c mklink /J "${dstNm}" "${srcNm}"`, { stdio: "pipe" })
      } else {
        fs.symlinkSync(srcNm, dstNm, "dir")
      }
    }
  }

  if (Array.isArray(spec.copyPaths)) {
    for (const rel of spec.copyPaths) {
      const src = path.join(repo, rel)
      const dst = path.join(targetDir, rel)
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true })
        fs.cpSync(src, dst, { recursive: true })
      }
    }
  }

  return targetDir
}

/**
 * Extract complete conversational turns from a session's message array.
 * Definition: one turn = everything the assistant replied between two `type === "user"` messages.
 * By default returns pure assistant body text only (no reasoning, tool calls, or verbose metadata)
 * to keep context lean. Supports either latest `turns` or an explicit 1-based `[fromTurn, toTurn]` range.
 */
export function extractLatestTurns(
  messages,
  { turns = 1, fromTurn, toTurn, includeReasoning = false, includeTools = false, includeMeta = false } = {},
) {
  const arr = Array.isArray(messages) ? messages : []
  const grouped = []
  let current = null

  const pushCurrent = () => {
    if (!current) return
    const text = current.texts.join("\n\n").trim()
    if (text || (includeReasoning && current.reasonings.length) || (includeTools && current.tools.length)) {
      const turn = {
        turnIndex: grouped.length + 1,
        text,
      }
      if (includeMeta) {
        turn.userPrompt = current.userPrompt
        turn.messageIDs = current.messageIDs
        turn.model = current.model
        turn.agent = current.agent
        turn.finish = current.finish
        turn.createdAt = current.createdAt
        turn.completedAt = current.completedAt
      }
      if (includeReasoning) turn.reasoning = current.reasonings.join("\n\n").trim()
      if (includeTools) turn.tools = current.tools
      grouped.push(turn)
    }
    current = null
  }

  for (const msg of arr) {
    if (!msg || typeof msg !== "object") continue
    if (msg.type === "user") {
      pushCurrent()
      const userText =
        typeof msg.text === "string"
          ? msg.text
          : Array.isArray(msg.content)
            ? msg.content.filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n")
            : ""
      current = {
        userPrompt: userText.slice(0, 200),
        messageIDs: [],
        model: null,
        agent: null,
        finish: null,
        createdAt: null,
        completedAt: null,
        texts: [],
        reasonings: [],
        tools: [],
      }
      continue
    }
    if (msg.type === "assistant") {
      if (!current) {
        current = {
          userPrompt: "",
          messageIDs: [],
          model: null,
          agent: null,
          finish: null,
          createdAt: null,
          completedAt: null,
          texts: [],
          reasonings: [],
          tools: [],
        }
      }
      if (msg.id) current.messageIDs.push(msg.id)
      if (msg.model) current.model = msg.model
      if (msg.agent) current.agent = msg.agent
      if (msg.finish) current.finish = msg.finish
      const created = msg.time?.created ?? null
      const completed = msg.time?.completed ?? msg.time?.streamed ?? null
      if (current.createdAt === null && created !== null) current.createdAt = created
      if (completed !== null) current.completedAt = completed

      const parts = Array.isArray(msg.content) ? msg.content : []
      for (const part of parts) {
        if (!part || typeof part !== "object") continue
        if (part.type === "text" && typeof part.text === "string" && part.text.trim()) {
          current.texts.push(part.text)
        } else if (includeReasoning && part.type === "reasoning" && typeof part.text === "string" && part.text.trim()) {
          current.reasonings.push(part.text)
        } else if (includeTools && part.type === "tool") {
          current.tools.push({
            tool: part.tool ?? part.name ?? "unknown",
            status: part.state?.status ?? part.status ?? "unknown",
          })
        }
      }
    }
  }
  pushCurrent()

  const totalTurns = grouped.length
  let selected
  if (fromTurn !== undefined || toTurn !== undefined) {
    const start = Math.max(1, Number(fromTurn) || 1)
    const end = Math.min(totalTurns, Number(toTurn) || totalTurns)
    selected = grouped.filter((t) => t.turnIndex >= start && t.turnIndex <= end)
  } else {
    const count = Math.max(1, Number(turns) || 1)
    selected = grouped.slice(-count)
  }

  return { totalTurns, turns: selected }
}

/**
 * Format extracted turns into compact plain Markdown (body text only by default).
 */
export function formatTurnsMarkdown({ sessionID, title, totalTurns, turns }) {
  const header = `# ${title || sessionID} (${sessionID}) · turns ${
    turns.length ? `${turns[0].turnIndex}..${turns[turns.length - 1].turnIndex}` : "none"
  }/${totalTurns}`
  const body = turns
    .map((t) => {
      const blocks = [`## Turn ${t.turnIndex}`, t.text || "(无正文)"]
      if (t.reasoning) blocks.push(`### Reasoning\n${t.reasoning}`)
      if (t.tools?.length) blocks.push(`### Tools\n${t.tools.map((x) => `- ${x.tool}: ${x.status}`).join("\n")}`)
      return blocks.join("\n\n")
    })
    .join("\n\n---\n\n")
  return `${header}\n\n${body}\n`
}

/**
 * Resolve a session reference (exact ses_... ID or title/directory substring) from a session list.
 */
export function resolveSessionMatch(query, sessions) {
  const q = String(query ?? "").trim()
  if (!q) throw new Error("Session ID or title query is required.")
  if (q.startsWith("ses_")) {
    const exact = sessions.find((s) => s.id === q)
    return { session: exact ?? { id: q, title: q }, exact: true }
  }
  const lower = q.toLowerCase()
  const exactTitle = sessions.find((s) => String(s.title ?? "").toLowerCase() === lower)
  if (exactTitle) return { session: exactTitle, exact: true }

  const matches = sessions.filter((s) => {
    const title = String(s.title ?? "").toLowerCase()
    const dir = String(s.location?.directory ?? s.directory ?? "").toLowerCase()
    return title.includes(lower) || dir.includes(lower)
  })
  if (matches.length === 0) {
    throw new Error(`No session matched "${q}". Use handoff.list to inspect available sessions.`)
  }
  if (matches.length === 1) return { session: matches[0], exact: false }
  // Prefer most recently updated match, and include candidates in caller note if needed
  matches.sort((a, b) => (b.time?.updated ?? b.time_updated ?? 0) - (a.time?.updated ?? a.time_updated ?? 0))
  return { session: matches[0], exact: false, ambiguousCount: matches.length }
}
