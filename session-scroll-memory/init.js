const plugin = require("@opencode/plugin")

module.exports = plugin.defineWindow((ctx) => {
  const sessions = ctx.GetService("Sessions")
  const timeline = ctx.GetService("Timeline")
  const positions = new Map()
  const keyOf = (s) => s ? `${s.serverId}:${s.id}` : null
  let active = null
  let generation = 0
  let restoring = false

  function remember() {
    if (restoring || !active || keyOf(sessions.Routed()) !== active) return
    const message = timeline.ActiveMessage()
    if (message) positions.set(active, message)
  }

  function switchSession() {
    const session = sessions.Routed()
    const key = keyOf(session)
    if (key === active) return
    active = key
    const turn = ++generation
    restoring = false
    if (!session) return

    // Ignore transient anchors while the newly selected view mounts.
    restoring = true
    const target = positions.get(key)
    const current = () => turn === generation && keyOf(sessions.Routed()) === key
    task.defer(() => {
      if (!current()) return
      if (target && timeline.ActiveMessage() !== target) {
        timeline.ScrollToMessage(session.id, target, { highlight: false })
      }
      // Older messages may still be paging in. Keep the saved anchor until
      // the next scroll rather than writing a temporary bottom position.
      task.delay(target ? 0.35 : 0.05, () => {
        if (!current()) return
        restoring = false
        if (!target) remember()
      })
    })
  }

  sessions.RoutedChanged.Connect(switchSession)
  timeline.ActiveMessageChanged.Connect(remember)
  switchSession()
})
