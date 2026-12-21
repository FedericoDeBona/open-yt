import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createReading } from '../public/reading.js'

function setup(t, api) {
  const elements = new Map()
  function element() {
    const classes = new Set()
    return Object.assign(new EventTarget(), {
      classList: { add: name => classes.add(name), contains: name => classes.has(name),
        toggle: (name, value) => value ? classes.add(name) : classes.delete(name) },
      children: [], dataset: {},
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
    onUpdate({ type: 'topic', topic })
    return response.promise
  })
  reading.setVideo({ id: 'playing1234' }, false)
  reading.openPreview(item)
  const guide = get('#brief-preview').children[0]
  assert.equal(guide.children[1].video, item.id)
  assert.deepEqual(starts, [])
  assert.equal(calls[0].path, '/videos/preview1234/reading')
  const [link] = guide.querySelectorAll('.moment-jump')
  link.onclick()
  assert.deepEqual(starts, [[item.id, 37]])
  assert.equal(get('#brief-dialog').open, false)
  assert.equal(get('#reading-content').children[0], guide)
  assert.equal(calls[0].signal.aborted, false)
  link.onclick()
  assert.deepEqual(seeks, [37])
  response.resolve({ clickbait: { level: 'basso' }, overview: 'Sintesi', topics: [topic] })
  await response.promise
  assert.equal(link['aria-current'], 'true')
  reading.close()
  get('#in-brief').onclick()
  assert.equal(calls.length, 1)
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

test('Summaries stay visible and a pending inline fact check follows the preview into the player', async t => {
  const topic = { title: 'Tema', summary: 'Testo', moments: [{ start: 37, end: 70, label: 'Passaggio' }], canVerify: true }
  const claim = { start: 42, claim: 'Un fatto' }
  const response = Promise.withResolvers()
  const checks = []
  const { reading, get, starts } = setup(t, async (_, { body, signal, onUpdate }) => {
    if (body.action === 'summary') return {
      clickbait: { level: 'basso' }, topics: [topic, { ...topic, summary: 'Altro testo', canVerify: false }]
    }
    checks.push({ body, signal })
    onUpdate({ type: 'claims', claims: [claim] })
    return response.promise
  })
  reading.openPreview({ id: 'preview1234' })
  await new Promise(resolve => setImmediate(resolve))
  const guide = get('#brief-preview').children[0]
  const [first, second] = guide.querySelectorAll('.reading-topic')
  assert.deepEqual(guide.querySelectorAll('.topic-summary').map(p => p.textContent), ['Testo', 'Altro testo'])
  assert.equal(second.querySelectorAll('.topic-check').length, 0)
  const [times] = first.querySelectorAll('.topic-times')
  const [moments] = first.querySelectorAll('.moment-list')
  const [facts] = first.querySelectorAll('.topic-check')
  const [box] = first.querySelectorAll('.reading-check')
  assert.equal(times['aria-controls'], moments.id)
  assert.equal(facts['aria-controls'], box.id)
  assert.equal(moments.hidden, true)
  assert.equal(box.hidden, true)
  times.onclick()
  assert.equal(moments.hidden, false)
  assert.equal(checks.length, 0)
  facts.onclick()
  assert.equal(moments.hidden, true)
  assert.equal(times['aria-expanded'], 'false')
  assert.equal(facts['aria-expanded'], 'true')
  assert.equal(box.hidden, false)
  assert.deepEqual(checks[0].body, { action: 'topic', ranges: [[37, 70]] })
  box.querySelectorAll('.reading-time')[0].onclick()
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
  assert.equal(box.querySelectorAll('.checked-claim').length, 1)
  assert.equal(box.querySelectorAll('.claim-sources').length, 1)
  assert.equal(box.querySelectorAll('.reading-source')[0].href, source.url)
  assert.equal(checks.length, 1)
  facts.onclick()
  assert.equal(box.hidden, true)
  assert.equal(facts['aria-expanded'], 'false')
})

test('Independent topics keep their own checks running until the preview closes', async t => {
  const topics = [0, 60].map(start => ({
    title: 'Tema', summary: 'Testo', canVerify: true, moments: [{ start, end: start + 60, label: 'Passaggio' }]
  }))
  const signals = []
  const { reading, get } = setup(t, async (_, { body, signal }) => {
    if (body.action === 'summary') return { clickbait: { level: 'basso' }, topics }
    signals.push(signal)
    return new Promise(() => {})
  })
  reading.openPreview({ id: 'preview1234' })
  await new Promise(resolve => setImmediate(resolve))
  const [first, second] = get('#brief-preview').querySelectorAll('.topic-check')
  first.onclick()
  second.onclick()
  assert.equal(first['aria-expanded'], 'true')
  assert.equal(second['aria-expanded'], 'true')
  assert.deepEqual(signals.map(signal => signal.aborted), [false, false])
  get('#brief-dialog').close()
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true])
})
