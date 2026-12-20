// Each group of 20 cards has 12 native recommendations, 5 nearby discoveries
// and 3 outside picks. Only the opening group reserves the first four cards.
const opening = 'NNNNAONANNONANNANOAN'
const regular = 'NANONNANNONANNANONAN'
const topics = [
  'archeologia subacquea', 'restauro oggetti antichi', 'fauna selvatica',
  'astronomia osservare il cielo', 'architettura delle città', 'viaggi in Asia centrale',
  'fotografia naturalistica', 'storia delle invenzioni', 'vulcani e geologia',
  'mestieri artigiani', 'esplorazioni oceaniche', 'dietro le quinte del cinema',
  'ingegneria ferroviaria', 'pittura e storia dell’arte', 'botanica e foreste',
  'cucine regionali italiane', 'spedizioni in montagna', 'origini delle lingue'
]
const normalize = text => (text || '').trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
const authorKey = text => normalize(text).replace(/[^\p{L}\p{N}]/gu, '')
const ignored = new Set('come cosa dove quando perche questo questa della delle degli alla nelle nella oggi parte video episodio puntata ufficiale italiano italia documentario'.split(' '))
const words = text => (normalize(text).match(/\p{L}{4,}/gu) || []).filter(word => !ignored.has(word))
const overlaps = (title, interests) => words(title).some(word => interests.has(word))

function eligible(item) {
  return item.kind === 'video' && !item.isMusic && !item.watchedPercent && !item.resumeSeconds &&
    item.duration > 180 && normalize(item.author) && item.title && item.title !== 'Video YouTube' &&
    !/\b(official (music )?video|video ufficiale|lyrics?|videoclip|full album|non crederai|incredibile|sconvolgente)\b|[!?]{3}/i.test(item.title)
}

// Take one result per topic before returning to the same search.
function interleave(groups) {
  const result = []
  for (let i = 0; groups.some(group => group[i]); i++) {
    for (const group of groups) if (group[i]) result.push(group[i])
  }
  return result
}

async function optional(load, fallback = [], timeout = 1800) {
  let timer
  try {
    return await Promise.race([load(), new Promise(resolve => {
      timer = setTimeout(() => resolve(fallback), timeout)
    })])
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}

function includeChannel(state, channel) {
  if (channel?.id) state.channels.add(channel.id)
  if (channel?.name) state.authors.add(authorKey(channel.name))
}

function includeProfile(state, videos) {
  for (const [index, item] of videos.entries()) {
    state.blocked.add(item.id)
    includeChannel(state, item.channel)
    if (item.author) state.authors.add(authorKey(item.author))
    if (item.kind !== 'video' || item.isMusic) continue
    state.titles.add(normalize(item.title))
    // Keep a deeper channel history without excluding every topic ever mentioned.
    if (index < 30) for (const word of words(item.title)) state.interests.add(word)
  }
}

function choose(state, source) {
  const pool = source === 'A' ? state.near : state.outside
  while (pool.length) {
    const { item, owner } = pool.shift()
    const author = authorKey(item.author)
    const title = normalize(item.title)
    if (state.channels.has(owner.id) || state.authors.has(authorKey(owner.name))) continue
    if (state.blocked.has(item.id) || state.authors.has(author) || state.titles.has(title)) continue
    if (source === 'O' && overlaps(title, state.interests)) continue
    state.seen.add(item.id)
    state.blocked.add(item.id)
    includeChannel(state, owner)
    state.authors.add(author)
    state.titles.add(title)
    return { ...item, homeDiscovery: source === 'A' ? 'near' : 'outside' }
  }
}

function mix(state, native) {
  const items = []
  while (native.length) {
    const slot = state.offset < 20 ? opening[state.offset] : regular[state.offset % 20]
    const extra = slot !== 'N' && choose(state, slot)
    items.push(extra || native.shift())
    state.offset++
  }
  return items
}

export function createHomeFeed({ load, profile, channels, related, search }) {
  let recent
  let round = Math.floor(Math.random() * topics.length)
  return async (client, account, refresh = false) => {
    const { version } = account
    if (recent?.version !== version) recent = { version, ids: [] }
    const session = recent
    const initial = {
      offset: 0, index: round, seen: new Set(), blocked: new Set(session.ids),
      channels: new Set(), authors: new Set(), titles: new Set(), interests: new Set(), near: [], outside: []
    }
    round = (round + 3) % topics.length
    // Warm the account cache while loading the first cards. A cursor can be
    // resumed much later, so check the cache again at selection time.
    profile(client, account, refresh).catch(() => {})
    const first = await load(client, version)
    const native = first.shelves.flatMap(row => row.items)
    includeProfile(initial, native)
    const ready = fresh(initial, native)
    const head = ready.splice(0, 4)
    initial.offset = head.length

    async function prepare(client, account, state, seeds, shelves = []) {
      const near = seeds.filter(eligible).slice(0, state.near.length < 8 ? 2 : 1)
        .map(seed => optional(() => related(client, seed.id, version)))
      const queries = []
      if (state.outside.length < 6) {
        for (let i = 0; i < topics.length && queries.length < 3; i++) {
          const topic = topics[state.index++ % topics.length]
          if (!overlaps(topic, state.interests)) queries.push(optional(() => search(topic + ' italiano')))
        }
      }
      const [relatedItems, outside] = await Promise.all([Promise.all(near).then(interleave), Promise.all(queries).then(interleave)])
      const candidates = [...new Map([...shelves, ...relatedItems].filter(eligible).map(item => [item.id, item])).values()]
      candidates.sort((a, b) => Number(overlaps(b.title, state.interests)) - Number(overlaps(a.title, state.interests)))
      const distant = outside.filter(eligible).slice(0, 15)
      const adjacent = candidates.slice(0, 50 - distant.length)
      const owners = await optional(() => channels(account, [...adjacent, ...distant]), new Map())
      function verified(items) {
        return items.flatMap(item => {
          const owner = owners.get(item.id)
          return owner?.id && !owner.isMusic ? [{ item, owner }] : []
        })
      }
      return [verified(adjacent), verified(distant)]
    }

    // Start discovery while the first four cards are already available.
    const pending = prepare(client, account, initial, native, first.topics)
    async function page(client, account, previous, next, extras, openingPage = false) {
      const [batch, [candidates, outside], familiar] = await Promise.all([
        next ? next(client) : { shelves: [] }, extras,
        optional(() => profile(client, account), null, openingPage ? 5000 : 1800)
      ])
      // A cached first page can be continued independently by multiple browsers.
      const state = structuredClone(previous)
      const videos = batch.shelves.flatMap(row => row.items)
      if (familiar) {
        includeProfile(state, familiar.history)
        for (const channel of familiar.subscriptions) includeChannel(state, channel)
      }
      includeProfile(state, videos)
      const recommendations = [...(openingPage ? ready : []), ...fresh(state, videos)]
      state.near = interleave([candidates, state.near]).slice(0, 40)
      // Rotate to new topics after a few pages even for prolific searches.
      state.outside.push(...outside)
      // Unknown subscriptions or history cannot certify a discovery.
      const items = familiar ? mix(state, recommendations) : recommendations
      if (!familiar) state.offset += items.length
      session.ids = [...new Set([...items.filter(item => item.homeDiscovery).map(item => item.id), ...session.ids])].slice(0, 150)
      const pending = batch.more && prepare(client, account, state, videos)
      return {
        shelves: [{ items }],
        more: batch.more ? (nextClient, nextAccount) => page(nextClient, nextAccount, state, batch.more, pending) : null
      }
    }

    if (!first.more || head.length < 4) {
      const result = await page(client, account, initial, first.more, pending, true)
      result.shelves[0].items.unshift(...head)
      return result
    }
    return { shelves: [{ items: head }], more: (nextClient, nextAccount) => page(nextClient, nextAccount, initial, first.more, pending, true) }
  }
}

function fresh(state, videos) {
  return videos.filter(item => {
    if (state.seen.has(item.id) || (item.kind === 'video' && !item.isMusic && item.watchedPercent === 100)) return false
    state.seen.add(item.id)
    return true
  })
}
