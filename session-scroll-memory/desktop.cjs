const { Plugin } = require('@opencode/plugin/gui')
const { createEffect } = require('solid-js')

// Electron Desktop 2.4.1: the timeline renders only a window of its rows.
const viewport = '[data-slot="session-timeline-scroll"] > .scroll-view__viewport'
const rowSelector = '[data-timeline-key]'

module.exports = Plugin.define({
  setup(ctx) {
    const saved = new Map()
    const controller = new AbortController()
    const options = { capture: true, passive: true, signal: controller.signal }
    const route = () => ctx.router.path().match(/\/server\/[^/?]+\/session\/[^/?#]+/)?.[0]
    let active, pending, frame, disposed = false

    function remember(event) {
      const el = event.target
      if (!active || pending || !(el instanceof Element) || !el.matches(viewport)) return
      if (active !== route() || !el.isConnected || !el.clientHeight) return
      const top = el.scrollTop
      const max = el.scrollHeight - el.clientHeight
      if (max <= 0) return
      if (max - top <= 4) {
        saved.delete(active) // let Desktop follow incoming replies
        return
      }
      const edge = el.getBoundingClientRect().top
      const row = Array.from(el.querySelectorAll(rowSelector)).find(node => {
        const rect = node.getBoundingClientRect()
        return rect.bottom > edge + 60 && rect.top < edge + el.clientHeight
      })
      saved.set(active, { top, key: row?.dataset.timelineKey, offset: row?.getBoundingClientRect().top - edge })
    }

    function stop() {
      cancelAnimationFrame(frame)
      pending = undefined
    }

    function interrupt(event) {
      if (!pending || !event.isTrusted) return
      if (event.type === 'keydown') {
        if (!['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(event.key)) return
      } else if (!event.target.closest?.('[data-slot="session-timeline-scroll"]')) return
      stop()
    }

    function restore() {
      const job = pending
      if (!job || active !== route() || performance.now() > job.until) return stop()
      const el = Array.from(document.querySelectorAll(viewport)).find(node => node.clientHeight > 0)
      if (el && el.scrollHeight > el.clientHeight + 4 && el.querySelector(rowSelector)) {
        const pos = job.position
        const anchor = pos.key && el.querySelector(`[data-timeline-key="${CSS.escape(pos.key)}"]`)
        const target = anchor ? el.scrollTop + anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - pos.offset : pos.top
        const dest = Math.min(el.scrollHeight - el.clientHeight - 5, Math.max(0, target))
        if (Math.abs(el.scrollTop - dest) > 0.75) {
          // Detach Desktop's auto-follow before moving the virtual viewport.
          el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true }))
          el.scrollTo({ top: dest, behavior: 'instant' })
          job.stableSince = 0
        } else if (anchor || !pos.key) {
          job.stableSince ||= performance.now()
          if (performance.now() - job.stableSince > 240) return stop()
        }
      }
      frame = requestAnimationFrame(restore)
    }

    document.addEventListener('scroll', remember, options)
    for (const type of ['wheel','pointerdown','touchstart','keydown']) document.addEventListener(type, interrupt, options)
    createEffect(() => {
      const next = route()
      if (disposed || next === active) return
      stop()
      active = next
      const position = saved.get(next)
      if (!position || history.state?.reveal || ctx.router.path().includes('#message-')) return
      pending = { position, until: performance.now() + 2500, stableSince: 0 }
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(restore) })
    })
    return () => {
      disposed = true
      stop()
      controller.abort()
      saved.clear()
    }
  },
})
