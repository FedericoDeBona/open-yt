// TV cards often only have a display name. Resolve the owner in batches so
// renames and aliases can't make a subscribed channel look new.
export async function homeChannels(account, videos, data) {
  const ids = [...new Set(videos.map(item => item.id))]
  const channels = new Map()
  const requests = []
  for (let i = 0; i < ids.length; i += 50) {
    requests.push(data(account, 'videos', {
      part: 'snippet', id: ids.slice(i, i + 50).join(','),
      fields: 'items(id,snippet(channelId,channelTitle,categoryId))'
    }))
  }
  for (const page of await Promise.all(requests)) {
    for (const { id, snippet } of page.items) {
      if (snippet?.channelId) channels.set(id, {
        id: snippet.channelId, name: snippet.channelTitle, isMusic: snippet.categoryId === '10'
      })
    }
  }
  return channels
}

async function subscriptions(account, data) {
  const channels = []
  const tokens = new Set()
  let pageToken
  do {
    if (tokens.has(pageToken)) throw new Error('Pagina delle iscrizioni ripetuta')
    tokens.add(pageToken)
    const page = await data(account, 'subscriptions', {
      part: 'snippet', mine: 'true', maxResults: '50', ...(pageToken && { pageToken }),
      fields: 'nextPageToken,items(snippet(title,resourceId(channelId)))'
    })
    for (const { snippet } of page.items) {
      const id = snippet?.resourceId?.channelId
      if (!id) throw new Error('Iscrizione senza canale')
      channels.push({ id, name: snippet.title })
    }
    pageToken = page.nextPageToken
  } while (pageToken)
  return channels
}

async function recentHistory(client, account, previous, history, data) {
  const recent = new Map()
  let page = await history(client)
  for (let i = 0; i < 30; i++) {
    for (const item of page.items) recent.set(item.id, item)
    if (page.items.some(item => previous.has(item.id))) {
      for (const [id, item] of previous) if (!recent.has(id)) recent.set(id, item)
      break
    }
    if (!page.more || recent.size >= 300 || i === 29) break
    page = await page.more(client)
  }
  const videos = [...recent.values()].slice(0, 300)
  const missing = videos.filter(item => !previous.get(item.id)?.channel)
  const owners = await homeChannels(account, missing, data)
  return videos.map(item => ({ ...item, channel: owners.get(item.id) || previous.get(item.id)?.channel }))
}

// Cache only in memory. An explicit Home refresh rechecks all subscriptions
// and the newest history entries, keeping the older part of the window.
export function createHomeProfile(history, data) {
  let cache
  return (client, account, refresh = false) => {
    const now = Date.now()
    if (cache?.version !== account.version) cache = { version: account.version }
    const entry = cache
    if (entry.pending) return entry.pending
    if (!refresh && entry.expires > now) return Promise.resolve(entry.profile)
    const previous = entry.rebuild > now ? new Map(entry.profile.history.map(item => [item.id, item])) : new Map()
    entry.expires = 0
    entry.pending = Promise.all([
      subscriptions(account, data), recentHistory(client, account, previous, history, data)
    ]).then(([subscriptions, history]) => {
      if (!previous.size) entry.rebuild = now + 30 * 60_000
      entry.expires = now + 120_000
      entry.profile = { subscriptions, history }
      return entry.profile
    }).finally(() => { delete entry.pending })
    return entry.pending
  }
}
