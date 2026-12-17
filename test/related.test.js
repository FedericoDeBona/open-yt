import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectSuggestions } from '../public/related.js'

const video = (id, title, author) => ({ id, title, author })
const start = video('a', 'Mauro da Mantova dichiara guerra alla Zanzara', 'Canale A')
const match = video('b', 'MAURO DA MANTOVA in studio – La Zanzara')
const other = video('c', 'Un nuovo gioco per console')
const programme = video('d', 'Il meglio della Zanzara')

test('autoplay and visible suggestions favour the same person, then programme, then channel', () => {
  const channel = video('e', 'Un altro programma', 'canale a')
  const items = Object.freeze([other, channel, programme, match])
  const first = selectSuggestions(items, start, null, [])
  assert.deepEqual(first.suggestions, [match, programme, channel, other])
  assert.equal(first.related.id, match.id)
  const skipped = selectSuggestions(items, start, null, [match])
  assert.deepEqual(skipped.suggestions, [programme, channel, other, match])
  assert.equal(skipped.related.id, programme.id)
  assert.equal(selectSuggestions(items, start, null, items).related, null)
})

test('the first title keeps autoplay on topic across a change of guest, until a fresh selection', () => {
  const guest = video('e', 'Donato al telefono')
  const items = [video('f', 'Donato interviene'), programme, other]
  assert.equal(selectSuggestions(items, guest, start, [start, match]).related.id, programme.id)
  assert.equal(selectSuggestions(items, guest, null, [start, match]).related.id, 'f')
})

test('phrases, accent folding and format distinguish candidates with overlapping words', () => {
  const current = video('a', 'Podcast · Città del Messico')
  const loose = video('b', 'Messico e le sue città')
  const phrase = video('c', 'Clip da CITTA del Messico')
  const best = video('d', 'Città del Messico | Podcast')
  const items = [loose, phrase, best]
  assert.deepEqual(selectSuggestions(items, current, null, []).suggestions, [best, phrase, loose])
})

test('dates, boilerplate and format alone leave the original YouTube order intact', () => {
  const items = [other, video('d', 'Podcast completo 2026 – puntata 123'), programme]
  const current = video('a', 'Podcast completo 2026 – puntata 123, i pianeti')
  assert.deepEqual(selectSuggestions(items, current, null, []).suggestions, items)
  assert.deepEqual(selectSuggestions(items, { id: 'a', title: null }, null, []).suggestions, items)
  assert.equal(selectSuggestions([], current, null, []).related, null)
})

test('Music preserves the order of the remaining radio tracks after recent plays', () => {
  const items = [other, programme, match]
  const result = selectSuggestions(items, { ...start, fromMusic: true }, null, [other])
  assert.deepEqual(result.suggestions, [programme, match])
  assert.deepEqual(result.related, { ...programme, fromMusic: true })
})
