import { compressedMemory } from './compressed-memory.js'

// Sheet links expire. Keep them out of the edition, bookmarks and disk.
// All hits, including cached sheets, are scoped to a visible news item.
export function newsPreviews(visible, account, now = Date.now) {
  const boards = compressedMemory(now)
  const pending = new Map()
  async function board(id) {
    if (!/^[\w-]{11}$/.test(id) || !visible(id)) return
    const user = account()
    if (!user) return
    const key = user.version + ':' + id
    const hit = boards.get(key)
    if (hit) return hit.board
    if (!pending.has(key)) {
      const work = user.previewBoard(id).then(board => {
        boards.set(key, { board }, now() + 10 * 60_000)
        return board
      })
      pending.set(key, work.finally(() => pending.delete(key)))
    }
    return pending.get(key)
  }
  async function metadata(id) {
    const grid = await board(id)
    if (grid) return { ...grid, url: '/api/briefing/sheet/' + id + '/$M' }
  }
  async function sheet(id, page) {
    if (!/^\d+$/.test(page)) return
    const grid = await board(id)
    if (!grid || Number(page) >= Math.ceil(grid.count / (grid.columns * grid.rows))) return
    const remote = URL.parse(grid.url.replace('$M', page))
    if (remote?.origin !== 'https://i.ytimg.com' || remote.username || remote.password ||
        !remote.pathname.startsWith('/sb/' + id + '/')) return
    const result = await fetch(remote, { redirect: 'error', signal: AbortSignal.timeout(6500) })
    if (!result.ok || !result.headers.get('content-type')?.startsWith('image/jpeg')) {
      await result.body?.cancel()
      return
    }
    return result.body
  }
  return { metadata, sheet }
}
