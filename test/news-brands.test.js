import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { brandCatalog, newsBrands } from '../public/news-brands.js'

const ids = (title, clip = {}, headline) => newsBrands({ title, clip }, headline).map(brand => brand.id)

test('Each news brand recognizes its name and has a distinct, local SVG symbol', () => {
  const sprite = readFileSync(new URL('../public/news-brands.svg', import.meta.url), 'utf8')
  const symbols = [...sprite.matchAll(/<symbol id="([a-z]+)"/g)].map(match => match[1])
  assert.equal(new Set(symbols).size, brandCatalog.length)
  assert.equal(symbols.length, brandCatalog.length)
  assert.doesNotMatch(sprite, /<script|<image|<foreignObject|\shref=|\son\w+=|url\(/i)
  for (const { id, name } of brandCatalog) {
    assert.ok(symbols.includes(id), name)
    assert.deepEqual(ids(name), [id], name)
  }
})

test('Displayed titles take precedence, aliases are grouped, and comparison cards show at most two brands', () => {
  assert.deepEqual(ids('Gemini e Google DeepMind contro Claude', { label: 'Anthropic, OpenAI e Microsoft' }), ['google', 'anthropic'])
  assert.deepEqual(ids('Nuovi test', { label: 'OpenAI ha aggiornato ChatGPT e GPT-5' }), ['openai'])
  assert.deepEqual(ids('Novità', { model: 'Claude Code' }), ['anthropic'])
  assert.deepEqual(ids('La prima demo', { detail: 'Il prototipo è di NVIDIA.' }), ['nvidia'])
  assert.deepEqual(ids('Uscita oggi', { insights: [{ title: 'Accesso', text: 'Su Xbox.' }] }), ['xbox'])
  assert.deepEqual(ids('Confronto fra Meta e xAI', {}, 'Il nuovo video di Google'), ['google', 'meta'])
  assert.deepEqual(ids('L’IA di Anthropic e OPENAI'), ['anthropic', 'openai'])
  assert.deepEqual(ids('DALL·E e ChatGPT'), ['openai'])
})

test('No logo for incidental links, publishers, channel names or misleading partial matches', () => {
  assert.deepEqual(ids('Dalle autorità arriva la conferma', { detail: 'La meta è vicina, metà strada è fatta.' }), [])
  assert.deepEqual(ids('Intelligenza e metaverso', { label: 'https://google.com/openai' }), [])
  assert.deepEqual(ids('Claude Monet e il suo giardino'), [])
  assert.deepEqual(newsBrands({ title: 'Notizie', clip: {}, sources: [{ title: 'OpenAI' }], videos: [{ author: 'Google' }] }), [])
})
