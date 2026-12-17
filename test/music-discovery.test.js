import test from 'node:test'
import assert from 'node:assert/strict'
import { discoveryRadios, explorationMixes } from '../src/music-discovery.js'
import { musicHighlights } from '../src/discovery.js'
import { musicIdentity } from '../public/music.js'

const song = (id, author = id, title = id) => ({ kind: 'video', id, author, title, duration: 210 })
const mix = (id, title = id) => ({ kind: 'playlist', id, title, seed: id + '-seed' })
const input = {
  shelves: [], history: [song('old', 'Known - Topic', 'Hit')], sources: [], previous: [], round: 0,
  stations: [[song('one'), song('two', 'Shared')], [song('three', 'Shared')]],
  extra: [[], [song('four', 'Shared'), song('five', 'Elsewhere')]]
}
const load = async id => [song(id + 'a'), song(id + 'b'), song(id + 'c')]

test('two discovery slots complement four distinct regular collections without changing their order', async () => {
  const radios = await discoveryRadios(input, load)
  assert.deepEqual(radios.map(item => [item.discovery, item.seed]), [['similar', 'three'], ['explore', 'five']])
  const shelves = [{ title: 'Mix', items: [mix('RDT0', 'Shared'), ...[1, 2, 3, 4, 5].map(i => mix('RDT' + i))] }]
  const grid = musicHighlights(shelves, [], [], radios)
  assert.deepEqual(grid.map(item => item.id), ['RDT1', 'RDT2', 'RDthree', 'RDT3', 'RDT4', 'RDfive'])
  assert.deepEqual(radios.map(item => item.selection[0].id), ['three', 'five'])
  assert.equal(shelves[0].items.length, 6)
})

test('heard songs, alternate uploads and duplicate recordings stay out of both queues', async () => {
  const duplicate = song('mv', 'Label', 'Known – Hit (Official Video)')
  const selections = await discoveryRadios({ ...input, stations: [[duplicate, song('one')]] }, async id => [
    duplicate, input.history[0], { ...song('seen'), watchedPercent: 1 },
    song('common'), song('alias', 'common', 'common'), song('other', 'Known'),
    ...await load(id)
  ])
  assert.equal(selections.length, 2)
  const all = selections.flatMap(row => row.selection)
  assert.equal(new Set(all.map(item => musicIdentity(item).key)).size, all.length)
  assert(!all.some(item => ['mv', 'old', 'seen'].includes(item.id)))
  assert(!selections[1].selection.some(item => item.author === 'Known'))
})

test('refresh favours different artists and skips failed or too short stations', async () => {
  const fresh = await discoveryRadios({ ...input, previous: ['elsewhere', 'shared'] }, load)
  assert.deepEqual(fresh.map(row => row.seed), ['one', 'four'])
  const failed = await discoveryRadios({
    ...input, extra: [[], [...input.extra[1], song('backup')]]
  }, async id => {
    if (id === 'three') throw Error('unavailable')
    return id === 'five' ? [] : load(id)
  })
  assert.equal(failed.length, 2)
  assert(!failed.some(item => ['three', 'five'].includes(item.seed)))
  assert.deepEqual(await discoveryRadios(input, async () => []), [])
  assert.deepEqual(musicHighlights([{ title: 'Mix', items: [mix('RDT')] }], [], [], []), [mix('RDT')])
})

test('artist and genre mixes rotate outside replay shelves and charts', () => {
  const shelves = [
    { title: 'Riascolta', items: [mix('RDE0')] },
    { title: 'Classifiche', items: [mix('RDG0')] },
    { title: 'Mix', items: [mix('RDE1', 'Known'), mix('RDE2'), mix('RDG1'), mix('RDG2'), mix('RDG3')] }
  ]
  assert.deepEqual(explorationMixes(shelves, input.history, 0).map(item => item.id), ['RDE2', 'RDG3'])
  assert.deepEqual(explorationMixes(shelves, input.history, 1).map(item => item.id), ['RDE2', 'RDG2'])
  assert.deepEqual(explorationMixes([], [], 0), [null, null])
})

test('a sparse feed can start two verified radios from Music recommendations, never charts', async () => {
  const shelves = [
    { title: 'Classifiche', items: [{ ...song('chart'), radio: 'RDchart' }] },
    { title: 'Musica', items: ['a', 'b'].map(id => ({ ...song(id), radio: 'RD' + id })) }
  ]
  const output = await discoveryRadios({ ...input, shelves, stations: [], extra: [[], []] }, load)
  assert.deepEqual(output.map(item => item.id), ['RDa', 'RDb'])
})
