// Expose only one thumbnail grid, separately from the saved watch history.
// The browser loads sheets on demand from the existing thumbnail origin.
export function storyboard(info) {
  const boards = info.storyboards?.boards?.map(b => ({
    url: b.template_url, width: b.thumbnail_width, height: b.thumbnail_height,
    columns: b.columns, rows: b.rows, count: b.thumbnail_count, interval: b.interval / 1000
  })) ?? []
  for (const f of info.formats || []) {
    if (f.protocol !== 'mhtml' || !f.fragments?.length || !f.fps) continue
    const { width, height, columns, rows } = f
    const first = f.fragments[0]?.url
    if (typeof first !== 'string') continue
    const url = first.replace(/M0(?=\.)/, 'M$M')
    if (!f.fragments.every((part, i) => part?.url === url.replace('$M', i))) continue
    boards.push({ url, width, height, columns, rows, count: Math.round(info.duration * f.fps), interval: 1 / f.fps })
  }
  return boards.filter(b => {
    const source = URL.parse(b.url)
    if (source?.origin !== 'https://i.ytimg.com' || source.username || source.password || !source.pathname.startsWith('/sb/')) return false
    if (![b.width, b.height, b.columns, b.rows, b.count].every(n => Number.isSafeInteger(n) && n > 0)) return false
    if (b.width * b.columns > 8192 || b.height * b.rows > 8192) return false
    if (b.count > b.rows * b.columns && !b.url.includes('$M')) return false
    if (!b.interval) b.interval = (info.basic_info?.duration || info.duration) / b.count
    return Number.isFinite(b.interval) && b.interval > 0
  }).sort((a, b) => b.width - a.width)[0]
}
