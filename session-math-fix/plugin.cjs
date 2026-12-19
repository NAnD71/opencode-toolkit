const { Plugin } = require('@opencode/plugin/gui')
const markdown = '[data-component="markdown"]'
const assistant = '[data-timeline-row="AssistantPart"]'
const marker = 'data-session-math-fix'
const skip = `pre,code,kbd,samp,math,svg,a,button,textarea,[contenteditable],.katex,.katex-display,[${marker}],[data-component="markdown-code"],[data-markdown-mode="live"]`
const command = /\\(?:boxed|fbox|[dt]?frac|sqrt|sum|prod|[io]*int|lim|infty|partial|nabla|begin|end|left|right|big|Big|bigg|Bigg|overline|underline|overbrace|underbrace|overset|underset|binom|hat|bar|tilde|vec|dot|ddot|mathbf|mathrm|mathbb|mathcal|mathsf|mathfrak|boldsymbol|operatorname|text|displaystyle|log|ln|exp|sin|cos|tan|max|min|sup|inf|det|gcd|cdot|times|div|pm|mp|leq?|geq?|neq?|approx|equiv|sim|propto|in|notin|subseteq?|supseteq?|cup|cap|emptyset|forall|exists|to|mapsto|[lr]ightarrow|leftarrow|implies|iff|ldots|cdots|dots|langle|rangle|lvert|rvert|Vert|[Aa]lpha|[Bb]eta|[Gg]amma|[Dd]elta|(?:var)?epsilon|zeta|eta|[Tt]heta|iota|kappa|[Ll]ambda|mu|nu|[Xx]i|[Pp]i|rho|[Ss]igma|tau|upsilon|[Pp]hi|chi|[Pp]si|[Oo]mega)\b/

// Markdown unescapes \[ and \] before the plugin sees them. Only infer
// missing delimiters when the remaining text has strong mathematical cues.
function candidates(text, standalone = false) {
  const result = []
  const stack = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '[') { stack.push(i); continue }
    if (text[i] !== ']' || !stack.length) continue
    const start = stack.pop()
    if (stack.length || i - start > 8192) continue
    const explicit = start > 0 && text[start - 1] === '\\' && text[i - 1] === '\\'
    const raw = text.slice(start + 1, explicit ? i - 1 : i)
    let tex = raw.trim()
    if (!tex || /\$|`|:\/\/|[A-Za-z]:\\|\u0000/.test(tex)) continue
    if (!explicit) {
      if (/[\w!\\]/.test(text[start - 1] || '') || text[i + 1] === '(') continue
      const formula = /[=<>]/.test(tex) && /(?:\^\{?[-+\w]|_\{|\b[a-zA-Z]\s*[_+*-]|^\w\s*=\s*[-+\d])/.test(tex)
      const symbol = standalone && /^\s+[A-Za-z]\s+$/.test(raw) && text.trim() === `[${raw}]`
      if (!symbol && !command.test(tex) && !formula && !/^\s.*\^\{?\d.*\s$/s.test(raw)) continue
    }
    // Markdown also eats one slash of a TeX row break at end of line.
    if (/\\begin\{(?:aligned|gathered|array|cases|[pbBvV]?matrix)\}/.test(tex)) {
      tex = tex.replace(/(?<!\\)\\[ \t]*\n/g, '\\\\\n')
    }
    result.push({ start: explicit ? start - 1 : start, end: i + 1, tex })
  }
  return result
}

module.exports = Plugin.define({
  setup() {
    let katex, frame
    const originals = new WeakMap()
    const queue = new Set()

    function render(tex) {
      const span = document.createElement('span')
      span.setAttribute(marker, '')
      span.style.cssText = 'display:block;overflow-x:auto;max-width:100%;text-align:center'
      try {
        katex ||= loadKatex()
        katex.render(tex, span, { displayMode: true, throwOnError: true, trust: false, maxExpand: 1000, maxSize: 10, strict: 'ignore' })
        return span
      } catch { return null }
    }

    // A lone '=' between math lines becomes a Setext H1 in Markdown. Only
    // reinsert it when a heading and its next paragraph form one equation.
    function repairHeadings(root) {
      for (const h of root.querySelectorAll('h1')) {
        if (h.closest(skip) || h.hidden || !/^\s*\\?\[/.test(h.textContent)) continue
        let p = h.nextElementSibling
        if (!p && h.parentElement.matches('[data-markdown-block]')) {
          const next = h.parentElement.nextElementSibling
          if (next?.matches('[data-markdown-block]')) p = next.firstElementChild
        }
        if (!p?.matches('p') || p.hidden || p.closest(skip) || h.querySelector(skip) || p.querySelector(skip)) continue
        const lhs = h.textContent.trim(), rhs = p.textContent.trim()
        if (lhs.includes(']') || !rhs.endsWith(']') || lhs.length + rhs.length > 8192) continue
        const text = `${lhs} = ${rhs}`
        const [item] = candidates(text)
        if (!item || item.start !== 0 || item.end !== text.length) continue
        const span = render(item.tex)
        if (!span) continue
        // Keep the host's Markdown block containers in place.
        h.hidden = p.hidden = true
        h.before(span)
        originals.set(span, () => { h.hidden = p.hidden = false; span.remove() })
      }
    }

    function renderRun(nodes, standalone) {
      const text = nodes.map(n => n.nodeType === 3 ? n.data : '\n').join('')
      if (!text.includes('[') || !text.includes(']')) return
      function point(offset) {
        for (const node of nodes) {
          const size = node.nodeType === 3 ? node.length : 1
          if (offset < size) return [node, offset]
          offset -= size
        }
      }
      for (const item of candidates(text, standalone).reverse()) {
        const [first, from] = point(item.start)
        const [last, to] = point(item.end - 1)
        const span = render(item.tex)
        if (!span) continue
        const range = document.createRange()
        range.setStart(first, from)
        range.setEnd(last, to + 1)
        const original = range.extractContents()
        originals.set(span, () => span.replaceWith(original))
        range.insertNode(span)
      }
    }

    function scan(parent) {
      if (parent.hidden || parent.matches(skip)) return
      if (parent.matches('p') && parent.querySelector('[data-markdown-word]') && !parent.querySelector(':not([data-markdown-word],br)')) {
        const text = parent.textContent.trim()
        const [item] = candidates(text, true)
        if (item && item.start === 0 && item.end === text.length) {
          const span = render(item.tex)
          if (span) {
            const old = Array.from(parent.childNodes)
            originals.set(span, () => span.replaceWith(...old))
            parent.replaceChildren(span)
            return
          }
        }
      }
      let run = []
      for (const child of Array.from(parent.childNodes)) {
        if (child.nodeType === 3 || child.nodeName === 'BR') { run.push(child); continue }
        if (run.length) { renderRun(run); run = [] }
        if (child.nodeType === 1) scan(child)
      }
      if (run.length) renderRun(run, parent.matches('p') && run.length === parent.childNodes.length)
    }

    function enqueue(root) {
      if (!root?.closest(assistant) || root.closest('[data-component="user-message"]')) return
      queue.add(root)
      frame ??= requestAnimationFrame(() => {
        frame = undefined
        for (const root of queue) if (root.isConnected && root.textContent.includes('[')) {
          repairHeadings(root)
          scan(root)
        }
        queue.clear()
      })
    }

    const observer = new MutationObserver(records => {
      for (const record of records) {
        const element = record.target.nodeType === 1 ? record.target : record.target.parentElement
        if (!element || element.closest(skip)) continue
        const root = element.closest(markdown)
        if (record.attributeName === 'data-timeline-row') element.querySelectorAll(markdown).forEach(enqueue)
        if (root) {
          if (!element.closest('[data-markdown-mode="live"]')) enqueue(root)
          continue
        }
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue
          if (node.matches(markdown)) enqueue(node)
          else node.querySelectorAll(markdown).forEach(enqueue)
        }
      }
    })
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributeFilter: ['data-markdown-mode', 'data-timeline-row'] })
    document.querySelectorAll(markdown).forEach(enqueue)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      queue.clear()
      for (const el of document.querySelectorAll(`[${marker}]`)) {
        originals.get(el)?.()
      }
    }
  },
})
