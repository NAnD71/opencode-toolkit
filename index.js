import fs from "node:fs"
import { readFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  extractLatestTurns,
  formatTurnsMarkdown,
  parseModelSpec,
  preparePromptText,
  prepareWorktree,
  resolveSessionMatch,
} from "./lib/helpers.js"
import { SessionWatcher } from "./lib/watcher.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const HANDOFF_TOOL_RE = /^handoff_(dispatch|relay|replies|list|watch)$/

async function listAllSessions(ctx, { directory, limit = 60 } = {}) {
  const page = await ctx.session.list({
    ...(directory ? { directory } : {}),
    limit,
  })
  if (Array.isArray(page)) return page
  return page?.data ?? page?.items ?? []
}

async function resolveTargetSession(ctx, ref) {
  const q = String(ref ?? "").trim()
  if (!q) throw new Error("session is required (ses_... ID or title keyword)")
  if (q.startsWith("ses_")) {
    const info = await ctx.session.get({ sessionID: q }).catch(() => null)
    return { session: info ?? { id: q, title: q }, exact: true }
  }
  const sessions = await listAllSessions(ctx, { limit: 100 })
  return resolveSessionMatch(q, sessions)
}

function jsonResult(obj) {
  return { content: JSON.stringify(obj, null, 2) }
}

export default {
  id: "session-handoff",
  async setup(ctx) {
    const watcher = new SessionWatcher({
      fetchSession: (sessionID) => ctx.session.get({ sessionID }),
      fetchMessages: (sessionID) => ctx.session.context({ sessionID }),
      notifySession: async (sessionID, text) => {
        try {
          await ctx.session.prompt({ sessionID, text })
        } catch (error) {
          console.error(`[session-handoff] failed to notify ${sessionID}:`, error)
        }
      },
    })

    // Auto-inject caller sessionID so coordinator never has to pass its own ID manually.
    await ctx.tool.hook("execute.before", (event) => {
      if (!HANDOFF_TOOL_RE.test(String(event?.tool ?? ""))) return
      if (!event.input || typeof event.input !== "object" || Array.isArray(event.input)) return
      const callerID = event.sessionID ?? event.context?.sessionID
      if (callerID && !event.input.notifySessionID) {
        event.input._callerSessionID = callerID
      }
    })

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "handoff",
        description:
          "Cross-session orchestration: dispatch 1..N parallel sessions with explicit provider/model/effort and event-driven watch, relay messages to existing sessions, and fetch complete latest assistant replies.",
      })

      editor.add({
        name: "dispatch",
        description:
          "Create and launch one or more parallel OpenCode sessions with explicit provider/model/variant, optional git worktree setup, and automatic event-driven completion watch.",
        options: { namespace: "handoff", codemode: true },
        input: {
          type: "object",
          properties: {
            tasks: {
              type: "array",
              minItems: 1,
              description: "One or more tasks to launch in parallel.",
              items: {
                type: "object",
                properties: {
                  title: { type: "string", description: "Session title." },
                  prompt: { type: "string", description: "Prompt text to send." },
                  promptFile: { type: "string", description: "Absolute path to a prompt file (used if prompt is omitted)." },
                  model: {
                    type: "string",
                    description: 'Shorthand "providerID/modelID" or "providerID/modelID#variant".',
                  },
                  providerID: { type: "string" },
                  modelID: { type: "string" },
                  variant: { type: "string", description: "Reasoning effort / variant, e.g. low/medium/high/xhigh/max." },
                  agent: { type: "string", description: 'Agent name, default "build".' },
                  directory: { type: "string", description: "Working directory for the session." },
                  allowQuestion: { type: "boolean", description: "Skip appending the no-popup question rule." },
                  worktree: {
                    type: "object",
                    description: "Optional git worktree to create/reuse before launching.",
                    properties: {
                      repo: { type: "string" },
                      branch: { type: "string" },
                      path: { type: "string" },
                      baseBranch: { type: "string" },
                      junctionNodeModules: { type: "boolean" },
                      copyPaths: { type: "array", items: { type: "string" } },
                    },
                    required: ["repo", "branch", "path"],
                  },
                },
                required: ["title"],
              },
            },
            watch: { type: "boolean", description: "Monitor launched sessions and report back when idle (default true)." },
            watchMode: {
              type: "string",
              enum: ["each", "all"],
              description: '"each" notifies as each session finishes; "all" waits until the entire batch finishes (default "each").',
            },
            notifySessionID: { type: "string", description: "Override session ID to receive watch reports." },
            _callerSessionID: { type: "string" },
          },
          required: ["tasks"],
        },
        execute: async (input) => {
          const tasks = Array.isArray(input.tasks) ? input.tasks : []
          const shouldWatch = input.watch !== false
          const watchMode = input.watchMode === "all" ? "all" : "each"
          const notifySessionID = input.notifySessionID || input._callerSessionID || null

          const launched = []
          for (const task of tasks) {
            const model = task.model
              ? parseModelSpec(task.model)
              : task.providerID && task.modelID
                ? parseModelSpec({ providerID: task.providerID, id: task.modelID, variant: task.variant })
                : undefined

            let directory = task.directory ? path.resolve(task.directory) : ctx.location.directory
            if (task.worktree) {
              directory = prepareWorktree(task.worktree)
            }

            const rawPrompt =
              task.prompt ??
              (task.promptFile ? fs.readFileSync(path.resolve(task.promptFile), "utf8") : "")
            if (!rawPrompt.trim()) {
              throw new Error(`Task "${task.title}" requires prompt or promptFile.`)
            }
            const promptText = preparePromptText(rawPrompt, { allowQuestion: Boolean(task.allowQuestion) })

            const created = await ctx.session.create({
              title: task.title,
              agent: task.agent || "build",
              ...(model ? { model } : {}),
              location: { directory },
            })
            const sessionID = created?.id ?? created?.data?.id
            if (!sessionID) throw new Error(`Failed to create session for "${task.title}"`)

            await ctx.session.prompt({ sessionID, text: promptText })
            launched.push({
              sessionID,
              title: task.title,
              directory,
              agent: task.agent || "build",
              model: created?.model ?? model ?? null,
            })
          }

          let watchID = null
          if (shouldWatch && notifySessionID) {
            watchID = watcher.addBatch({
              notifySessionID,
              mode: watchMode,
              targets: launched.map((l) => ({ ...l, expectRunning: true })),
            })
          }

          return jsonResult({
            launched,
            watch: watchID ? { id: watchID, mode: watchMode, notifySessionID } : null,
          })
        },
      })

      editor.add({
        name: "relay",
        description:
          "Deliver a message to an existing OpenCode session (by ses_... ID or title keyword), optionally switching its model and/or watching for its reply.",
        options: { namespace: "handoff", codemode: true },
        input: {
          type: "object",
          properties: {
            session: { type: "string", description: "Target session ID (ses_...) or title/directory keyword." },
            text: { type: "string", description: "Message to deliver." },
            model: { type: "string", description: 'Optional model switch before prompting ("provider/id#variant").' },
            delivery: { type: "string", enum: ["steer", "queue"] },
            watch: { type: "boolean", description: "Notify caller when the target session finishes this turn (default false)." },
            notifySessionID: { type: "string" },
            _callerSessionID: { type: "string" },
          },
          required: ["session", "text"],
        },
        execute: async (input) => {
          const { session, ambiguousCount } = await resolveTargetSession(ctx, input.session)
          if (input.model) {
            const parsed = parseModelSpec(input.model)
            await ctx.session.switchModel({ sessionID: session.id, model: parsed })
          }
          await ctx.session.prompt({
            sessionID: session.id,
            text: input.text,
            ...(input.delivery ? { delivery: input.delivery } : {}),
          })

          let watchID = null
          const notifySessionID = input.notifySessionID || input._callerSessionID || null
          if (input.watch && notifySessionID) {
            watchID = watcher.addBatch({
              notifySessionID,
              mode: "each",
              targets: [{ sessionID: session.id, title: session.title, expectRunning: true }],
            })
          }

          return jsonResult({
            delivered: true,
            sessionID: session.id,
            title: session.title,
            ...(ambiguousCount ? { note: `Matched most recent of ${ambiguousCount} sessions.` } : {}),
            watchID,
          })
        },
      })

      editor.add({
        name: "replies",
        description:
          "Fetch complete assistant body text for the latest N turns or an explicit [fromTurn, toTurn] range (1 turn = assistant replies between two user prompts). Supports mode='file' to dump a deterministic range to disk for an explore subagent without bloating main context.",
        options: { namespace: "handoff", codemode: true },
        input: {
          type: "object",
          properties: {
            session: { type: "string", description: "Target session ID (ses_...) or title/directory keyword." },
            turns: { type: "integer", minimum: 1, maximum: 50, description: "Latest N complete turns (default 1; ignored if fromTurn/toTurn set)." },
            fromTurn: { type: "integer", minimum: 1, description: "1-based start turn index (inclusive) for deterministic range." },
            toTurn: { type: "integer", minimum: 1, description: "1-based end turn index (inclusive) for deterministic range." },
            mode: {
              type: "string",
              enum: ["inline", "file"],
              description: '"inline" returns compact body text directly (default); "file" writes exact range to a temp .md file and returns only path + stats for explore to summarize.',
            },
            outputFile: { type: "string", description: "Optional explicit output path when mode='file'." },
            format: { type: "string", enum: ["markdown", "json"], description: 'Output format (default "markdown", pure body text, minimal overhead).' },
            includeReasoning: { type: "boolean", description: "Include reasoning blocks (default false)." },
            includeTools: { type: "boolean", description: "Include tool call summaries (default false)." },
            includeMeta: { type: "boolean", description: "Include per-turn metadata in json format (default false)." },
          },
          required: ["session"],
        },
        execute: async (input) => {
          const { session, ambiguousCount } = await resolveTargetSession(ctx, input.session)
          const messages = await ctx.session.context({ sessionID: session.id })
          const { totalTurns, turns } = extractLatestTurns(messages, {
            turns: input.turns ?? 1,
            fromTurn: input.fromTurn,
            toTurn: input.toTurn,
            includeReasoning: Boolean(input.includeReasoning),
            includeTools: Boolean(input.includeTools),
            includeMeta: Boolean(input.includeMeta),
          })
          const format = input.format === "json" ? "json" : "markdown"
          const payload =
            format === "json"
              ? JSON.stringify(
                  {
                    sessionID: session.id,
                    title: session.title,
                    totalTurns,
                    returnedTurns: turns.length,
                    ...(ambiguousCount ? { note: `Matched most recent of ${ambiguousCount} sessions.` } : {}),
                    turns,
                  },
                  null,
                  2,
                )
              : formatTurnsMarkdown({ sessionID: session.id, title: session.title, totalTurns, turns })

          if (input.mode === "file") {
            const rangeTag = turns.length
              ? `turns-${turns[0].turnIndex}-${turns[turns.length - 1].turnIndex}`
              : "turns-empty"
            const ext = format === "json" ? "json" : "md"
            const defaultDir = path.join(os.tmpdir(), "opencode", "handoff-replies")
            const outPath = input.outputFile
              ? path.resolve(input.outputFile)
              : path.join(defaultDir, `${session.id}-${rangeTag}.${ext}`)
            fs.mkdirSync(path.dirname(outPath), { recursive: true })
            fs.writeFileSync(outPath, payload, "utf8")
            return jsonResult({
              sessionID: session.id,
              title: session.title,
              totalTurns,
              range: turns.length ? [turns[0].turnIndex, turns[turns.length - 1].turnIndex] : null,
              filePath: outPath,
              bytes: Buffer.byteLength(payload, "utf8"),
              lines: payload.split("\n").length,
              ...(ambiguousCount ? { note: `Matched most recent of ${ambiguousCount} sessions.` } : {}),
            })
          }

          return { content: payload }
        },
      })

      editor.add({
        name: "list",
        description: "List recent OpenCode sessions (optionally filtered by title/directory keyword).",
        options: { namespace: "handoff", codemode: true },
        input: {
          type: "object",
          properties: {
            query: { type: "string", description: "Substring filter against title or directory." },
            directory: { type: "string", description: "Exact directory filter." },
            limit: { type: "integer", minimum: 1, maximum: 100, description: "Max sessions to return (default 20)." },
          },
        },
        execute: async (input) => {
          const maxReturn = input.limit ?? 20
          const sessions = await listAllSessions(ctx, {
            directory: input.directory,
            limit: input.query ? Math.max(maxReturn, 100) : maxReturn,
          })
          const q = String(input.query ?? "").trim().toLowerCase()
          const filtered = q
            ? sessions.filter((s) => {
                const title = String(s.title ?? "").toLowerCase()
                const dir = String(s.location?.directory ?? s.directory ?? "").toLowerCase()
                return title.includes(q) || dir.includes(q)
              })
            : sessions
          const items = filtered.slice(0, input.limit ?? 20).map((s) => ({
            id: s.id,
            title: s.title,
            directory: s.location?.directory ?? s.directory ?? null,
            model: s.model ?? null,
            agent: s.agent ?? null,
            updated: s.time?.updated ?? null,
          }))
          return jsonResult({ count: items.length, sessions: items })
        },
      })

      editor.add({
        name: "watch",
        description: "Manage event-driven completion watches on existing sessions (add / list / remove).",
        options: { namespace: "handoff", codemode: true },
        input: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["add", "list", "remove"] },
            sessions: {
              type: "array",
              items: { type: "string" },
              description: "For add: session IDs or title keywords to watch.",
            },
            watchMode: { type: "string", enum: ["each", "all"] },
            watchID: { type: "string", description: "For remove: watch batch ID." },
            notifySessionID: { type: "string" },
            _callerSessionID: { type: "string" },
          },
          required: ["action"],
        },
        execute: async (input) => {
          if (input.action === "list") {
            return jsonResult({ watches: watcher.snapshot() })
          }
          if (input.action === "remove") {
            const removed = watcher.removeBatch(input.watchID)
            return jsonResult({ watchID: input.watchID, removed })
          }
          const notifySessionID = input.notifySessionID || input._callerSessionID || null
          if (!notifySessionID) throw new Error("Cannot determine notifySessionID for watch.")
          const refs = Array.isArray(input.sessions) ? input.sessions : []
          if (refs.length === 0) throw new Error("sessions array is required for action=add.")
          const resolved = []
          for (const ref of refs) {
            const { session } = await resolveTargetSession(ctx, ref)
            resolved.push({ sessionID: session.id, title: session.title })
          }
          const watchID = watcher.addBatch({
            notifySessionID,
            mode: input.watchMode === "all" ? "all" : "each",
            targets: resolved,
          })
          return jsonResult({ watchID, notifySessionID, targets: resolved })
        },
      })
    })

    // Register bundled skill so every session can discover and load it automatically.
    try {
      const skillPath = path.join(__dirname, "skills", "session-handoff", "SKILL.md")
      const content = await readFile(skillPath, "utf8")
      await ctx.skill.transform((editor) => {
        editor.add({
          id: "session-handoff",
          name: "Session Handoff",
          description:
            "Dispatch single or parallel OpenCode sessions with explicit provider/model/reasoning effort and event-driven monitoring, relay messages to existing sessions, and retrieve latest N complete assistant replies.",
          path: skillPath,
          content,
        })
      })
    } catch (error) {
      console.error("[session-handoff] skill registration failed:", error)
    }

    // Subscribe to real-time session status transitions for zero-polling monitoring.
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: ["session.status"],
          signal: controller.signal,
        })) {
          try {
            const sid = event?.data?.sessionID
            const statusType = event?.data?.status?.type ?? event?.data?.status
            if (sid && statusType) {
              await watcher.handleStatusEvent(sid, statusType)
            }
          } catch (error) {
            console.error("[session-handoff] status event handling failed:", error)
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error("[session-handoff] event subscription failed:", error)
        }
      }
    })()

    return () => controller.abort()
  },
}
