import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createReading } from '../public/reading.js'

function setup(t, api) {
  const elements = new Map()
  function element(tag) {
    const classes = new Set()
    return Object.assign(new EventTarget(), {
      classList: { add: name => classes.add(name), contains: name => classes.has(name),
        toggle: (name, value) => value ? classes.add(name) : classes.delete(name) },
      tag, children: [], dataset: {},
      setAttribute(key, value) { this[key] = value },
      removeAttribute(key) { delete this[key] },
      replaceChildren(...children) { this.children = children },
      append(...children) {
        this.children.push(...children)
        for (const child of children) if (child instanceof EventTarget) child.parent = this
      },
      prepend(...children) { this.children.unshift(...children) },
      contains: () => false, querySelector: () => null,
      querySelectorAll(selector) {
        return this.children.flatMap(child => selector === '.' + child.className ? [child] : child.querySelectorAll?.(selector) || [])
      },
      before(child) { this.parent.children.splice(this.parent.children.indexOf(this), 0, child) },
      showModal() { this.open = true },
      close() { this.open = false; this.dispatchEvent(new Event('close')) },
      remove() {}
    })
  }
  function get(selector) {
    if (selector === '.watch-sheet[open]') return null
    if (!elements.has(selector)) elements.set(selector, element())
    return elements.get(selector)
  }
  globalThis.document = { querySelector: get, createElement: element, createElementNS: element }
  t.after(() => { delete globalThis.document })
  const starts = [], seeks = []
  const reading = createReading(api, Object.assign(new EventTarget(), { matches: true }), element(), {
    seek: seconds => seeks.push(seconds),
    watchedButton: item => ({ video: item.id }),
    playMoment(item, seconds) {
      starts.push([item.id, seconds])
      reading.setVideo(item, false)
    }
  })
  return { reading, get, starts, seeks }
}

test('A preview transfers an unfinished summary to the player without restarting the request', async t => {
  const item = { id: 'preview1234', title: 'Anteprima' }
  const topic = { title: 'Tema', summary: 'Testo', moments: [{ start: 37, end: 70, label: 'Passaggio' }] }
  const response = Promise.withResolvers()
  const calls = []
  const { reading, get, starts, seeks } = setup(t, (path, { signal, onUpdate }) => {
    calls.push({ path, signal })
    onUpdate({ type: 'clickbait', clickbait: { level: 'basso' }, summarySource: 'NVIDIA' })
    onUpdate({ type: 'topic', topic })
    return response.promise
  })
  reading.setVideo({ id: 'playing1234' }, false)
  reading.openPreview(item)
  const guide = get('#brief-preview').children[0]
  assert.equal(guide.querySelectorAll('.summary-source')[0].textContent, 'Sunto di NVIDIA')
  assert.equal(guide.children[1].video, item.id)
  assert.deepEqual(starts, [])
  assert.equal(calls[0].path, '/videos/preview1234/reading')
  const [chapter] = guide.querySelectorAll('.reading-topic')
  assert.ok(!chapter.open)
  chapter.open = true
  guide.querySelectorAll('.topic-times')[0].onclick()
  const [link] = guide.querySelectorAll('.moment-jump')
  link.onclick()
  assert.deepEqual(starts, [[item.id, 37]])
  assert.equal(get('#brief-dialog').open, false)
  assert.equal(get('#reading-content').children[0], guide)
  assert.equal(calls[0].signal.aborted, false)
  link.onclick()
  assert.deepEqual(seeks, [37])
  response.resolve({ clickbait: { level: 'basso' }, overview: 'Sintesi', summarySource: 'NVIDIA', topics: [topic] })
  await response.promise
  assert.equal(link['aria-current'], 'true')
  assert.equal(chapter.open, true)
  assert.equal(guide.querySelectorAll('.moment-list')[0].hidden, false)
  reading.close()
  get('#in-brief').onclick()
  assert.equal(calls.length, 1)
  assert.deepEqual(guide.querySelectorAll('.summary-source').map(el => el.textContent), ['Sunto di NVIDIA'])
})

test('Closing the preview cancels only its own stream', t => {
  const signals = []
  const { reading, get } = setup(t, (_, { signal }) => {
    signals.push(signal)
    return new Promise(() => {})
  })
  reading.setVideo({ id: 'playing1234' }, false)
  get('#in-brief').onclick()
  reading.openPreview({ id: 'preview1234' })
  get('#brief-dialog').close()
  assert.deepEqual(signals.map(signal => signal.aborted), [false, true])
  assert.equal(get('#reading-content').hidden, false)
})

test('Chapters start closed and a pending inline fact check follows the preview into the player', async t => {
  const claim = { id: 'b', start: 42, claim: 'Un fatto' }
  const topic = { title: 'Tema', summary: 'Testo', moments: [{ start: 37, end: 70, label: 'Passaggio' }],
    facts: [{ id: 'a', start: 39, claim: 'Un altro fatto' }, claim] }
  const response = Promise.withResolvers()
  const checks = []
  const { reading, get, starts } = setup(t, async (_, { body, signal }) => {
    if (body.action === 'summary') return {
      clickbait: { level: 'basso' }, summarySource: 'YouTube', topics: [topic, { ...topic, summary: 'Altro testo', facts: [] }]
    }
    checks.push({ body, signal })
    return response.promise
  })
  reading.openPreview({ id: 'preview1234' })
  await new Promise(resolve => setImmediate(resolve))
  const guide = get('#brief-preview').children[0]
  const [first, second] = guide.querySelectorAll('.reading-topic')
  assert.equal(guide.querySelectorAll('.summary-source')[0].textContent, 'Sunto di YouTube')
  assert.equal(guide.querySelectorAll('.chapter-number').length, 0)
  assert.equal(first.tag, 'details')
  assert.equal(first.children[0].tag, 'summary')
  assert.equal(first.children[0].textContent, topic.title)
  assert.ok(!first.open && !second.open)
  assert.ok(first.name && first.name === second.name)
  first.open = true
  assert.deepEqual(guide.querySelectorAll('.topic-summary').map(p => p.textContent), ['Testo', 'Altro testo'])
  assert.equal(second.querySelectorAll('.topic-facts').length, 1)
  assert.equal(second.querySelectorAll('.no-facts').length, 1)
  assert.equal(second.querySelectorAll('.verify-fact').length, 0)
  const [times] = first.querySelectorAll('.topic-times')
  const [moments] = first.querySelectorAll('.moment-list')
  const [facts] = first.querySelectorAll('.topic-facts')
  const [box] = first.querySelectorAll('.reading-check')
  const [collapse] = first.querySelectorAll('.topic-collapse')
  assert.equal(collapse.hidden, true)
  assert.equal(times['aria-controls'], moments.id)
  assert.equal(facts['aria-controls'], box.id)
  assert.equal(moments.hidden, true)
  assert.equal(box.hidden, true)
  times.onclick()
  assert.equal(moments.hidden, false)
  assert.equal(collapse.hidden, false)
  collapse.onclick()
  assert.equal(moments.hidden, true)
  assert.equal(collapse.hidden, true)
  times.onclick()
  assert.equal(checks.length, 0)
  facts.onclick()
  assert.equal(moments.hidden, true)
  assert.equal(times['aria-expanded'], 'false')
  assert.equal(facts['aria-expanded'], 'true')
  assert.equal(box.hidden, false)
  assert.deepEqual(box.querySelectorAll('.claim').map(p => p.textContent), ['Un altro fatto', 'Un fatto'])
  assert.equal(checks.length, 0)
  const [other, selected] = box.querySelectorAll('.verify-fact')
  selected.onclick()
  assert.deepEqual(checks[0].body, { action: 'fact', factId: 'b' })
  assert.equal(selected.hidden, true)
  assert.ok(!other.hidden)
  box.querySelectorAll('.reading-time')[1].onclick()
  assert.deepEqual(starts, [['preview1234', 42]])
  assert.equal(get('#reading-content').children[0], guide)
  assert.equal(checks[0].signal.aborted, false)
  times.onclick()
  assert.equal(box.hidden, true)
  const source = { title: 'Fonte', url: 'https://example.org/', quote: 'Estratto' }
  response.resolve({ checks: [{ ...claim, verdict: 'confirmed', reason: 'Esito', evidence: [source] }] })
  await new Promise(resolve => setImmediate(resolve))
  facts.onclick()
  assert.equal(box.hidden, false)
  const [firstResult, secondResult] = box.querySelectorAll('.fact-result')
  assert.equal(firstResult.children.length, 0)
  assert.equal(secondResult.querySelectorAll('.claim-sources').length, 1)
  assert.equal(box.querySelectorAll('.checked-claim').length, 2)
  assert.equal(box.querySelectorAll('.claim-sources').length, 1)
  assert.equal(box.querySelectorAll('.reading-source')[0].href, source.url)
  assert.equal(checks.length, 1)
  facts.onclick()
  assert.equal(box.hidden, true)
  assert.equal(facts['aria-expanded'], 'false')
})

test('Independent topics keep their own checks running until the preview closes', async t => {
  const topics = [0, 60].map(start => ({
    title: 'Tema', summary: 'Testo', facts: [{ id: String(start), claim: 'Fatto', start }], moments: [{ start, end: start + 60, label: 'Passaggio' }]
  }))
  const signals = []
  const { reading, get } = setup(t, async (_, { body, signal }) => {
    if (body.action === 'summary') return { clickbait: { level: 'basso' }, topics }
    signals.push(signal)
    return new Promise(() => {})
  })
  reading.openPreview({ id: 'preview1234' })
  await new Promise(resolve => setImmediate(resolve))
  for (const chapter of get('#brief-preview').querySelectorAll('.reading-topic')) {
    chapter.open = true
    const [facts] = chapter.querySelectorAll('.topic-facts')
    const before = signals.length
    facts.onclick()
    assert.equal(signals.length, before)
    chapter.querySelectorAll('.verify-fact')[0].onclick()
    chapter.open = false
    assert.equal(facts['aria-expanded'], 'true')
  }
  assert.deepEqual(signals.map(signal => signal.aborted), [false, false])
  get('#brief-dialog').close()
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true])
})
