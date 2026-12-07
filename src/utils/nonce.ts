// A double-quoted string, with backslash escapes. Written so that it cannot backtrack (#704).
const QUOTED = '"[^"\\\\]*(?:\\\\.[^"\\\\]*)*"'
// One scan finds everything that matters: quoted strings to step over, the tags that take a
// nonce, and the `>` that closes them.
const SCAN_RE = new RegExp(`${QUOTED}|<(link|script|style)\\b|>`, 'gi')
const QUOTED_AT_RE = new RegExp(QUOTED, 'y')
const TAG_SLOT: Record<string, number> = { link: 0, script: 2, style: 4 }

/**
 * Adds the nonce attribute to every `<link>`, `<script>` and `<style>` tag of an HTML chunk.
 *
 * Tag names inside a quoted string (an attribute value holding serialized HTML, for example)
 * are left alone. The chunk is walked once and only cut where a tag receives its nonce, so
 * the cost does not grow with the number of attributes on the page.
 */
export function injectNonceToTags<T>(element: T, nonce: string): T | string {
  // Skip non-string elements
  if (typeof element !== 'string') {
    return element
  }
  const attribute = ` nonce="${nonce}"`
  // A tag takes its nonce once a `>` outside quotes closes it. Before each `>`, only the first
  // tag of each name counts: `open` holds its [start, end of name], -1 when there is none.
  const open = [-1, 0, -1, 0, -1, 0]
  let waiting = false
  let result = ''
  let last = 0
  SCAN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SCAN_RE.exec(element)) !== null) {
    const tagName = match[1]
    if (tagName !== undefined) {
      const slot = TAG_SLOT[tagName.toLowerCase()]!
      if (open[slot] !== -1) {
        continue
      }
      const end = match.index + match[0].length
      // `<script"..."` is not a script tag: a quoted string glued to the name is part of it.
      if (element.charCodeAt(end) === 34) {
        QUOTED_AT_RE.lastIndex = end
        if (QUOTED_AT_RE.test(element)) {
          continue
        }
      }
      open[slot] = match.index
      open[slot + 1] = end
      waiting = true
    }
    else if (waiting && match[0] === '>') {
      for (;;) {
        let slot = -1
        for (let i = 0; i < open.length; i += 2) {
          if (open[i] !== -1 && (slot === -1 || open[i]! < open[slot]!)) {
            slot = i
          }
        }
        if (slot === -1) {
          break
        }
        const start = open[slot]!
        const nameEnd = open[slot + 1]!
        result += element.slice(last, start) + element.slice(start, nameEnd).toLowerCase() + attribute
        last = nameEnd
        open[slot] = -1
      }
      waiting = false
    }
  }
  return last === 0 ? element : result + element.slice(last)
}
