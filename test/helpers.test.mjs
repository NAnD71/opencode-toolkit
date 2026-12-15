import assert from "node:assert/strict"
import test from "node:test"
import { extractLatestTurns, parseModelSpec, preparePromptText, resolveSessionMatch } from "../lib/helpers.js"
import { SessionWatcher } from "../lib/watcher.js"

test("parseModelSpec handles string shorthand and object form", () => {
  assert.deepEqual(parseModelSpec("iiap/gpt-6.2-sol#medium"), {
    providerID: "iiap",
    id: "gpt-6.2-sol",
    variant: "medium",
  })
  assert.deepEqual(parseModelSpec("ikun-jm/gemini-4-neon"), {
    providerID: "ikun-jm",
    id: "gemini-4-neon",
  })
  assert.deepEqual(parseModelSpec({ providerID: "iiap", modelID: "gpt-6.3-astra", variant: "high" }), {
    providerID: "iiap",
    id: "gpt-6.3-astra",
    variant: "high",
  })
})

test("preparePromptText appends no-popup rule once unless allowed", () => {
  const p = preparePromptText("Do work")
  assert.match(p, /严禁调用 `question`/)
  assert.equal(preparePromptText(p), p)
  assert.equal(preparePromptText("Do work", { allowQuestion: true }), "Do work")
})

test("extractLatestTurns groups assistant text between two user prompts and supports explicit range", () => {
  const messages = [
    { type: "user", text: "Turn 1 prompt" },
    { type: "assistant", id: "m1", content: [{ type: "tool", tool: "read", state: { status: "completed" } }] },
    { type: "synthetic", text: "mid-turn background notification should not split turn" },
    { type: "assistant", id: "m2", model: { providerID: "iiap", id: "gpt-6.2-sol", variant: "medium" }, content: [{ type: "text", text: "Turn 1 reply" }] },
    { type: "user", text: "Turn 2 prompt" },
    { type: "assistant", id: "m3", content: [{ type: "reasoning", text: "thinking..." }, { type: "text", text: "Turn 2 part A" }] },
    { type: "assistant", id: "m4", finish: "stop", content: [{ type: "text", text: "Turn 2 part B" }] },
  ]
  const latest1 = extractLatestTurns(messages, { turns: 1 })
  assert.equal(latest1.totalTurns, 2)
  assert.equal(latest1.turns.length, 1)
  assert.equal(latest1.turns[0].text, "Turn 2 part A\n\nTurn 2 part B")
  assert.equal("reasoning" in latest1.turns[0], false)
  assert.equal("userPrompt" in latest1.turns[0], false)

  const ranged = extractLatestTurns(messages, { fromTurn: 1, toTurn: 1, includeTools: true })
  assert.equal(ranged.turns.length, 1)
  assert.equal(ranged.turns[0].turnIndex, 1)
  assert.equal(ranged.turns[0].text, "Turn 1 reply")
  assert.equal(ranged.turns[0].tools.length, 1)

  const withReasoning = extractLatestTurns(messages, { turns: 2, includeReasoning: true, includeMeta: true })
  assert.equal(withReasoning.turns[1].reasoning, "thinking...")
  assert.equal(withReasoning.turns[1].finish, "stop")
})

test("resolveSessionMatch prefers exact ID, exact title, then most recent substring", () => {
  const sessions = [
    { id: "ses_1", title: "旧收尾中枢", time: { updated: 100 } },
    { id: "ses_2", title: "项目收尾中枢：Map2D", time: { updated: 200 } },
  ]
  assert.equal(resolveSessionMatch("ses_1", sessions).session.id, "ses_1")
  assert.equal(resolveSessionMatch("收尾中枢", sessions).session.id, "ses_2")
  assert.equal(resolveSessionMatch("收尾中枢", sessions).ambiguousCount, 2)
})

test("SessionWatcher notifies coordinator in each and all modes", async () => {
  const sent = []
  const watcher = new SessionWatcher({
    fetchSession: async (sid) => ({ id: sid, title: `Title ${sid}` }),
    fetchMessages: async (sid) => [
      { type: "user", text: "go" },
      { type: "assistant", id: `msg_${sid}`, content: [{ type: "text", text: `Done ${sid}` }] },
    ],
    notifySession: async (sid, text) => sent.push({ sid, text }),
  })

  watcher.addBatch({
    notifySessionID: "ses_coord",
    mode: "all",
    targets: [
      { sessionID: "ses_a", title: "Task A", expectRunning: true },
      { sessionID: "ses_b", title: "Task B", expectRunning: true },
    ],
  })

  await watcher.handleStatusEvent("ses_a", "idle")
  assert.equal(sent.length, 0)
  await watcher.handleStatusEvent("ses_b", "idle")
  assert.equal(sent.length, 1)
  assert.equal(sent[0].sid, "ses_coord")
  assert.match(sent[0].text, /Done ses_a/)
  assert.match(sent[0].text, /Done ses_b/)
  assert.equal(watcher.snapshot().length, 0)
})
