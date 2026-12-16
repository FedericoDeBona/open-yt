// The server already ranks these tracks. Preserve that order for new picks,
// then fill any remaining slots from the oldest previously displayed batch.
export function musicPicks(items, played, shown, positions) {
  const recent = new Map(shown.map((id, index) => [id, index]))
  const eligible = items.filter(({ id }) =>
    !played.has(id) && !positions.local.has(id) && !positions.remote.has(id))
  const fresh = eligible.filter(item => !recent.has(item.id))
  const previous = eligible.filter(item => recent.has(item.id))
    .sort((a, b) => recent.get(b.id) - recent.get(a.id))
  return fresh.concat(previous).slice(0, 13)
}
