import { browseScroll, uiRect } from './orientation.js'

// Sample the visible stories and their immediate neighbours before a batch
// of mutations. Binary search avoids measuring every card on a long page.
export function keepPlace(root, update, view = browseScroll(), rect = uiRect) {
  if (!root.isConnected || view.scrollTop <= 0 || !root.childElementCount) return update()
  const rows = root.children
  const height = view.clientHeight
  let lo = 0, hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (rect(rows[mid]).bottom < 0) lo = mid + 1
    else hi = mid
  }
  const anchors = []
  for (let i = Math.max(0, lo - 1); i < rows.length; i++) {
    const card = rows[i]
    const { top, bottom } = rect(card)
    anchors.push({ card, top, distance: Math.abs(top + bottom - height) })
    if (top > height) break
  }
  update()
  // An event promoted to the top must not pull the reader along with it.
  // Prefer stories still in order relative to the surrounding cards.
  const remaining = anchors.filter(a => a.card.parentElement === root).map(a => ({ ...a, current: rect(a.card).top }))
  let best
  for (const [i, anchor] of remaining.entries()) {
    const top = anchor.current
    const crossed = remaining.filter((other, j) => j !== i && (j < i) !== (other.current < top)).length
    if (!best || crossed < best.crossed || (crossed === best.crossed && anchor.distance < best.distance)) {
      best = { crossed, distance: anchor.distance, delta: top - anchor.top }
    }
  }
  // Measure after layout so native scroll anchoring is never counted twice.
  if (best && Math.abs(best.delta) >= 1) view.scrollTop += best.delta
}
