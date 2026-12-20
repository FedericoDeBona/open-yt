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

async function optional(load) {
  let timer
  try {
    return await Promise.race([load(), new Promise(resolve => {
      timer = setTimeout(() => resolve([]), 1800)
    })])
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

function includeProfile(state, videos) {
  for (const item of videos) {
    state.blocked.add(item.id)
    if (item.kind !== 'video' || item.isMusic) continue
    state.authors.add(normalize(item.author))
    state.titles.add(normalize(item.title))
    for (const word of words(item.title)) state.interests.add(word)
  }
}

function choose(state, source) {
  const pool = source === 'A' ? state.near : state.outside
  while (pool.length) {
    const item = pool.shift()
    const author = normalize(item.author)
    const title = normalize(item.title)
    if (state.blocked.has(item.id) || state.authors.has(author) || state.titles.has(title)) continue
    if (source === 'O' && overlaps(title, state.interests)) continue
    state.seen.add(item.id)
    state.blocked.add(item.id)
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

export function createHomeFeed({ load, history, related, search }) {
  let recent
  let round = Math.floor(Math.random() * topics.length)
  return async (client, version) => {
    if (recent?.version !== version) recent = { version, ids: [] }
    const session = recent
    const initial = {
      offset: 0, index: round, seen: new Set(), blocked: new Set(session.ids),
      authors: new Set(), titles: new Set(), interests: new Set(), near: [], outside: []
    }
    round = (round + 3) % topics.length
    const watched = optional(() => history(client))
    const first = await load(client, version)
    const native = first.shelves.flatMap(row => row.items)
    includeProfile(initial, native)
    const ready = fresh(initial, native)
    const head = ready.splice(0, 4)
    initial.offset = head.length

    function prepare(client, state, seeds) {
      const seed = seeds.find(eligible)
      const near = seed ? optional(() => related(client, seed.id, version)) : []
      const queries = []
      if (state.outside.length < 6) {
        for (let i = 0; i < topics.length && queries.length < 3; i++) {
          const topic = topics[state.index++ % topics.length]
          if (!overlaps(topic, state.interests)) queries.push(optional(() => search(topic + ' italiano')))
        }
      }
      return Promise.all([near, Promise.all(queries).then(interleave)])
    }

    // Start discovery while the first four cards are already available.
    const pending = prepare(client, initial, native)
    async function page(client, previous, next, extras, openingPage = false) {
      const [batch, [relatedItems, outside], historyItems] = await Promise.all([
        next ? next(client) : { shelves: [] }, extras, openingPage ? watched : []
      ])
      // A cached first page can be continued independently by multiple browsers.
      const state = structuredClone(previous)
      const videos = batch.shelves.flatMap(row => row.items)
      includeProfile(state, historyItems)
      includeProfile(state, videos)
      const recommendations = [...(openingPage ? ready : []), ...fresh(state, videos)]
      const candidates = [...(openingPage ? first.topics || [] : []), ...relatedItems].filter(eligible)
      candidates.sort((a, b) => Number(overlaps(b.title, state.interests)) - Number(overlaps(a.title, state.interests)))
      state.near = interleave([candidates, state.near]).slice(0, 40)
      // Rotate to new topics after a few pages even for prolific searches.
      state.outside.push(...outside.filter(eligible).slice(0, 12))
      const items = mix(state, recommendations)
      session.ids = [...new Set([...items.filter(item => item.homeDiscovery).map(item => item.id), ...session.ids])].slice(0, 150)
      const pending = batch.more && prepare(client, state, videos)
      return {
        shelves: [{ items }],
        more: batch.more ? nextClient => page(nextClient, state, batch.more, pending) : null
      }
    }

    if (!first.more || head.length < 4) {
      const result = await page(client, initial, first.more, pending, true)
      result.shelves[0].items.unshift(...head)
      return result
    }
    return { shelves: [{ items: head }], more: nextClient => page(nextClient, initial, first.more, pending, true) }
  }
}

function fresh(state, videos) {
  return videos.filter(item => {
    if (state.seen.has(item.id) || (item.kind === 'video' && !item.isMusic && item.watchedPercent === 100)) return false
    state.seen.add(item.id)
    return true
  })
}
