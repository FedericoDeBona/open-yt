import test from 'node:test'
import assert from 'node:assert/strict'
import { newsPreviews } from '../src/briefing-previews.js'

const id = 'abcdefghijk'
const board = { url: 'https://i.ytimg.com/sb/' + id + '/grid/M$M.jpg?sigh=secret',
  width: 160, height: 90, columns: 5, rows: 5, interval: 10, count: 29 }

test('previews share metadata, hide signed links and require a visible video at each request', async t => {
  let visible = true, calls = 0, received = 0
  const get = newsPreviews(value => visible && value === id, () => ({ version: 'a',
    async previewBoard() { calls++; return board }
  }))
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    received++
    assert.equal(url.href, board.url.replace('$M', '1'))
    assert.equal(opts.redirect, 'error')
    return new Response('jpeg', { headers: { 'content-type': 'image/jpeg' } })
  })
  assert.equal(await get.metadata('../invalid!'), undefined)
  assert.equal(await get.metadata('other123456'), undefined)
  const [grid, again] = await Promise.all([get.metadata(id), get.metadata(id)])
  assert.deepEqual(grid, again)
  assert.equal(grid.url, '/api/briefing/sheet/' + id + '/$M')
  assert.equal(calls, 1)
  for (const page of ['2', '-1', '0?q', '1.0', '']) assert.equal(await get.sheet(id, page), undefined)
  assert.equal(await new Response(await get.sheet(id, '1')).text(), 'jpeg')
  visible = false
  assert.equal(await get.metadata(id), undefined)
  assert.equal(await get.sheet(id, '1'), undefined)
  assert.equal(received, 1)
  assert.equal(calls, 1)
})

test('sheets cannot reach a different video or a foreign origin, and failed metadata is retried', async t => {
  t.mock.method(globalThis, 'fetch', assert.fail)
  for (const url of [board.url.replace(id, 'other123456'), board.url.replace('i.ytimg.com', 'other.test')]) {
    let calls = 0
    const get = newsPreviews(() => true, () => ({ async previewBoard() {
      if (!calls++) throw Error('offline')
      return { ...board, url }
    } }))
    await assert.rejects(get.metadata(id), /offline/)
    assert.equal(await get.sheet(id, '0'), undefined)
    assert.equal(calls, 2)
  }
})
