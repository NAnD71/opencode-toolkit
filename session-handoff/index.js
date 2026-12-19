import fs from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  parseModelSpec,
  preparePromptText,
  prepareWorktree,
  resolveSessionMatch,
  sessionStatus,
} from "./lib/helpers.js"
import { sessionReplies, renderReplies } from "./lib/history.js"
import { SessionWatcher } from "./lib/watcher.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const notifyMode = { type: "string", enum: ["auto", "file"], description: "默认长回复落盘；file 只回报路径。" }

async function listAllSessions(ctx, { directory, limit = 60 } = {}) {
  const page = await ctx.session.list({
    ...(directory ? { directory } : {}),
    limit,
  })
  if (Array.isArray(page)) return page
  return page?.data ?? page?.items ?? []
}

async function resolveTargetSession(ctx, ref, options) {
  const q = String(ref ?? "").trim()
  if (!q) throw new Error("session is required (ses_... ID or title keyword)")
  if (q.startsWith("ses_")) {
    return { session: await ctx.session.get({ sessionID: q }), exact: true }
  }
  const sessions = await listAllSessions(ctx, { limit: 100 })
  return resolveSessionMatch(q, sessions, options)
}

function jsonResult(obj) {
  return { content: JSON.stringify(obj) }
}

export default {
  id: "session-handoff",
  async setup(ctx) {
    const watcher = new SessionWatcher(ctx)

    await ctx.tool.transform((editor) => {
      editor.namespace({
        name: "handoff",
        description:
          "跨会话派单、监控、传达和收回复。Dispatch, watch, relay and retrieve replies.",
      })

      editor.add({
        name: "dispatch",
        description:
          "派发独立会话，默认逐个回报。",
        options: { namespace: "handoff", codemode: true },
        input: {
          type: "object",
          properties: {
            tasks: {
              type: "array",
              minItems: 1,
              items: {
                type: "object",
                properties: {
                  title: { type: "string", minLength: 1 },
                  prompt: { type: "string" },
                  promptFile: { type: "string", description: "任务书绝对路径，与 prompt 二选一。" },
                  model: {
                    type: "string",
                    description: 'providerID/modelID[#variant]',
                  },
                  providerID: { type: "string" },
                  modelID: { type: "string" },
                  variant: { type: "string" },
                  agent: { type: "string" },
                  directory: { type: "string" },
                  allowQuestion: { type: "boolean" },
                  worktree: {
                    type: "object",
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
            watch: { type: "boolean" },
            notifyMode,
            watchMode: {
              type: "string",
              enum: ["each", "all"],
            },
            notifySessionID: { type: "string" },
          },
          required: ["tasks"],
        },
        execute: async (input, context) => {
          const tasks = Array.isArray(input.tasks) ? input.tasks : []
          const shouldWatch = input.watch !== false
          const watchMode = input.watchMode === "all" ? "all" : "each"
          const notifySessionID = input.notifySessionID || context.sessionID

          if (shouldWatch && !notifySessionID) throw new Error("需要回报会话 ID")
          const prepared = tasks.map(task => {
            const model = task.model
              ? parseModelSpec(task.model)
              : task.providerID || task.modelID || task.variant
                ? parseModelSpec({ providerID: task.providerID, id: task.modelID, variant: task.variant })
                : undefined
            if (task.variant && model && !model.variant) model.variant = task.variant

            const rawPrompt =
              task.prompt ??
              (task.promptFile ? fs.readFileSync(path.resolve(task.promptFile), "utf8") : "")
            if (!rawPrompt.trim()) {
              throw new Error(`Task "${task.title}" requires prompt or promptFile.`)
            }
            return { task, model, text: preparePromptText(rawPrompt, task) }
          })
          const results = await Promise.allSettled(prepared.map(async ({ task, model, text }) => {
            const directory = task.worktree ? prepareWorktree(task.worktree) : path.resolve(ctx.location.directory, task.directory ?? ".")
            const created = await ctx.session.create({
              title: task.title,
              agent: task.agent || "build",
              ...(model ? { model } : {}),
              location: { directory },
            })
            const sessionID = created?.id ?? created?.data?.id
            if (!sessionID) throw new Error(`Failed to create session for "${task.title}"`)

            const prompt = await ctx.session.prompt({ sessionID, text })
            return {
              sessionID, promptID: prompt.id,
              title: task.title,
              directory,
              agent: task.agent || "build",
              model: created?.model ?? model ?? null,
            }
          }))
          const launched = results.filter(r => r.status === "fulfilled").map(r => r.value)
          const failed = results.flatMap((r, i) => r.status === "rejected" ? [{ title: tasks[i].title, error: String(r.reason) }] : [])
          const watch = shouldWatch && launched.length
            ? await watcher.addBatch({ notifySessionID, mode: watchMode, notifyMode: input.notifyMode, targets: launched }) : null

          return jsonResult({
            launched: launched.map(({ promptID, ...session }) => session),
            ...(failed.length ? { failed } : {}),
            watch: watch ? { id: watch.watchID, mode: watchMode, notifySessionID, active: watch.active } : null,
          })
        },
      })

      editor.add({
        name: "relay",
        description:
          "向已有会话传达消息。重名时用 ID。",
        options: { namespace: "handoff", codemode: true },
        input: {
          type: "object",
          properties: {
            session: { type: "string" },
            text: { type: "string", minLength: 1 },
            model: { type: "string", description: "providerID/modelID[#variant]" },
            delivery: { type: "string", enum: ["steer", "queue"] },
            watch: { type: "boolean", description: "默认不跟进。" },
            notifyMode,
            notifySessionID: { type: "string" },
            pickLatest: { type: "boolean", description: "仅用户明确要求选最近更新时使用。" },
          },
          required: ["session", "text"],
        },
        execute: async (input, context) => {
          const { session, ambiguousCount } = await resolveTargetSession(ctx, input.session, input)
          const notifySessionID = input.notifySessionID || context.sessionID
          if (input.watch && (!notifySessionID || session.id === notifySessionID)) throw new Error("监控对象和回报会话必须不同")
          if (input.model) {
            const parsed = parseModelSpec(input.model)
            await ctx.session.switchModel({ sessionID: session.id, model: parsed })
          }
          const prompt = await ctx.session.prompt({
            sessionID: session.id,
            text: input.text,
            ...(input.delivery ? { delivery: input.delivery } : {}),
          })

          const watch = input.watch ? await watcher.addBatch({
            notifySessionID, notifyMode: input.notifyMode,
            targets: [{ sessionID: session.id, title: session.title, promptID: prompt.id }],
          }) : null

          return jsonResult({
            delivered: true,
            sessionID: session.id,
            title: session.title,
            ...(ambiguousCount ? { note: `Matched most recent of ${ambiguousCount} sessions.` } : {}),
            watchID: watch?.watchID ?? null,
          })
        },
      })

      editor.add({
        name: "replies",
        description:
          "按用户发问分轮，取最近 N 轮或指定闭区间的正文。file 只返回路径及统计。",
        options: { namespace: "handoff", codemode: true },
        input: {
          type: "object",
          properties: {
            session: { type: "string", description: "ID 或标题/目录关键词。" },
            turns: { type: "integer", minimum: 1, maximum: 50, description: "默认 1，指定范围时忽略。" },
            fromTurn: { type: "integer", minimum: 1 },
            toTurn: { type: "integer", minimum: 1 },
            mode: { type: "string", enum: ["inline", "file"] },
            outputFile: { type: "string", description: "新文件路径，默认自动生成。" },
            format: { type: "string", enum: ["markdown", "json"] },
            includeReasoning: { type: "boolean" },
            includeTools: { type: "boolean" },
            includeMeta: { type: "boolean", description: "仅 JSON。" },
          },
          required: ["session"],
        },
        execute: async (input) => {
          const { session } = await resolveTargetSession(ctx, input.session)
          const result = await sessionReplies(session, input, ctx)
          const output = renderReplies(session, result, input)
          return typeof output === "string" ? { content: output } : jsonResult(output)
        },
      })

      editor.add({
        name: "list",
        description: "按标题或目录查最近会话及状态。",
        options: { namespace: "handoff", codemode: true },
        input: {
          type: "object",
          properties: {
            query: { type: "string" },
            directory: { type: "string" },
            limit: { type: "integer", minimum: 1, maximum: 100 },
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
            status: sessionStatus(s),
          }))
          return jsonResult({ count: items.length, sessions: items })
        },
      })

      editor.add({
        name: "watch",
        description: "监控已有会话，已空闲立即回报。",
        options: { namespace: "handoff", codemode: true },
        input: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["add", "list", "remove"] },
            sessions: {
              type: "array",
              items: { type: "string" },
              description: "add 时指定 ID 或标题。",
            },
            watchMode: { type: "string", enum: ["each", "all"] },
            watchID: { type: "string", description: "remove 时指定。" },
            notifyMode,
            notifySessionID: { type: "string" },
          },
          required: ["action"],
        },
        execute: async (input, context) => {
          if (input.action === "list") {
            return jsonResult({ watches: watcher.snapshot() })
          }
          if (input.action === "remove") {
            const removed = await watcher.removeBatch(input.watchID)
            return jsonResult({ watchID: input.watchID, removed })
          }
          const notifySessionID = input.notifySessionID || context.sessionID
          if (!notifySessionID) throw new Error("Cannot determine notifySessionID for watch.")
          const refs = Array.isArray(input.sessions) ? input.sessions : []
          if (refs.length === 0) throw new Error("sessions array is required for action=add.")
          const resolved = []
          for (const ref of refs) {
            const { session } = await resolveTargetSession(ctx, ref)
            if (!resolved.some(t => t.sessionID === session.id)) resolved.push({ sessionID: session.id, title: session.title })
          }
          const watch = await watcher.addBatch({
            notifySessionID,
            notifyMode: input.notifyMode,
            mode: input.watchMode === "all" ? "all" : "each",
            targets: resolved,
          })
          return jsonResult({ ...watch, notifySessionID })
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
            "跨会话派单与监控、传达消息、按轮收取回复。Session handoff and monitoring.",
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

    void watcher.restore()
    return () => { controller.abort(); return watcher.tail }
  },
}
