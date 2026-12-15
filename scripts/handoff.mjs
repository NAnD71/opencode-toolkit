#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { CLI, renderReplies, sessionReplies } from "../lib/history.js"
import {
  parseModelSpec,
  preparePromptText,
  prepareWorktree,
  resolveSessionMatch,
} from "../lib/helpers.js"

function apiGet(apiPath) {
  const out = execFileSync(CLI, ["api", "get", apiPath], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  })
  return JSON.parse(out)
}

function apiPost(apiPath, body) {
  const out = execFileSync(CLI, ["api", "post", apiPath, "--data", JSON.stringify(body)], {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  })
  return JSON.parse(out)
}

function parseFlags(argv) {
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith("--")) continue
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (!next || next.startsWith("--")) {
      flags[key] = true
    } else {
      flags[key] = next
      i++
    }
  }
  return flags
}

function resolveSession(ref) {
  if (String(ref).startsWith("ses_")) return apiGet(`/api/session/${encodeURIComponent(ref)}`).data
  const res = apiGet("/api/session?limit=100")
  const sessions = Array.isArray(res) ? res : res?.data ?? res?.items ?? []
  return resolveSessionMatch(ref, sessions, { pickLatest: flags["pick-latest"] === true }).session
}

const [cmd, ...rest] = process.argv.slice(2)
const flags = parseFlags(rest)

if (cmd === "list") {
  const limit = Number(flags.limit || 20)
  const res = apiGet(`/api/session?limit=${Math.max(limit, 40)}`)
  const sessions = Array.isArray(res) ? res : res?.data ?? res?.items ?? []
  const q = String(flags.query || "").toLowerCase()
  const filtered = q
    ? sessions.filter((s) => `${s.title ?? ""} ${s.location?.directory ?? ""}`.toLowerCase().includes(q))
    : sessions
  console.log(
    JSON.stringify(
      filtered.slice(0, limit).map((s) => ({
        id: s.id,
        title: s.title,
        directory: s.location?.directory ?? null,
        model: s.model ?? null,
      })),
      null,
      2,
    ),
  )
} else if (cmd === "replies") {
  if (!flags.session) throw new Error("--session <id|keyword> is required")
  const target = resolveSession(flags.session)
  const result = await sessionReplies(target, {
    turns: Number(flags.turns || 1),
    fromTurn: flags["from-turn"] ? Number(flags["from-turn"]) : undefined,
    toTurn: flags["to-turn"] ? Number(flags["to-turn"]) : undefined,
    includeReasoning: Boolean(flags.reasoning),
    includeTools: Boolean(flags.tools),
    includeMeta: Boolean(flags.meta),
  })
  const output = renderReplies(target, result, {
    format: flags.format, mode: flags.file ? "file" : "inline", outputFile: typeof flags.file === "string" ? flags.file : undefined,
  })
  process.stdout.write(typeof output === "string" ? output : JSON.stringify(output))
} else if (cmd === "relay") {
  if (!flags.session || !flags.text) throw new Error("--session and --text are required")
  const target = resolveSession(flags.session)
  if (flags.model) {
    apiPost(`/api/session/${target.id}/model`, { model: parseModelSpec(flags.model) })
  }
  apiPost(`/api/session/${target.id}/prompt`, { text: flags.text })
  console.log(JSON.stringify({ delivered: true, sessionID: target.id, title: target.title }, null, 2))
} else if (cmd === "dispatch") {
  if (!flags.manifest) throw new Error("--manifest <tasks.json> is required")
  const items = JSON.parse(fs.readFileSync(path.resolve(flags.manifest), "utf8"))
  const launched = []
  for (const item of items) {
    const model = item.model
      ? parseModelSpec(item.model)
      : item.providerID && item.modelID
        ? parseModelSpec({ providerID: item.providerID, id: item.modelID, variant: item.variant })
        : undefined
    let directory = item.directory ? path.resolve(item.directory) : process.cwd()
    if (item.worktree) directory = prepareWorktree(item.worktree)
    const rawPrompt = item.prompt ?? fs.readFileSync(path.resolve(item.promptFile), "utf8")
    const created = apiPost("/api/session", {
      title: item.title,
      agent: item.agent || "build",
      ...(model ? { model } : {}),
      location: { directory },
    })
    const sid = created?.data?.id ?? created?.id
    if (!sid) throw new Error(`Failed to create session for ${item.title}`)
    apiPost(`/api/session/${sid}/prompt`, {
      text: preparePromptText(rawPrompt, { allowQuestion: Boolean(item.allowQuestion) }),
    })
    launched.push({ sessionID: sid, title: item.title, directory, model: created?.data?.model ?? model ?? null })
  }
  console.log(JSON.stringify(launched, null, 2))
} else {
  console.error("Usage: handoff.mjs <list|replies|relay|dispatch> [flags]")
  process.exit(2)
}
