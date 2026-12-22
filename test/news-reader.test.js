import test from 'node:test'
import assert from 'node:assert/strict'
import { deskItems, insightsFor, newsUpdate } from '../public/news-model.js'
import { groupHighlights, selectClips, webHighlights } from '../src/news-highlights.js'

const tag = { name: 'IA e modelli', theme: 'IA' }
const page = { url: 'https://www.ansa.it/news', title: 'Aurora 3', time: 12, tags: new Set(['aurora']),
  text: 'Il laboratorio ha pubblicato il modello Aurora 3. Gli studenti potranno usarlo gratuitamente fino al mese di maggio.' }
const release = { model: 'Aurora 3', headline: 'Esce Aurora 3', launch: true, label: 'Il laboratorio presenta il modello.', publishedAt: 1 }
const price = { model: 'Aurora 3', headline: 'Cambia il prezzo', label: 'La licenza costa dieci euro.', publishedAt: 2 }
const access = { model: 'Aurora 3', headline: 'Apertura alle scuole', label: 'Accesso gratuito per gli studenti.', publishedAt: 3 }
const desk = (clips, topic = tag) => deskItems({ videos: [], sources: [page], clips }, topic)
const prefs = { international: true, interests: 'Aurora', exclude: 'Sport', rules: [] }

test('The reader flags every added development since reading, independently of order, rewording and extra coverage', () => {
  const [before] = desk([release])
  const [updated] = desk([price, { ...release, label: 'Il laboratorio mette online il modello.' }, access])
  const changes = newsUpdate(updated, before.version)
  assert.deepEqual(changes.added.map(i => updated.parts[i].title), [access.headline, price.headline])
  assert.equal(changes.revised[0].earlier, release.label)
  const [reordered] = desk([access, price, updated.parts[2].clip])
  assert.equal(newsUpdate(reordered, updated.version), undefined)
  assert.equal(newsUpdate({ ...updated, provisional: true }, before.version), undefined)
  const [renamed] = desk([{ ...release, headline: 'Aurora 3 è disponibile', label: 'Il laboratorio presenta il modello!' }])
  assert.equal(newsUpdate(renamed, before.version), undefined)
  const [coverage] = desk([{ ...release, sources: [page] }])
  assert.equal(newsUpdate(coverage, before.version).source, true)
  assert.equal(newsUpdate(coverage, before.version).added, undefined)
  assert.equal(newsUpdate(before, coverage.version), undefined)
  assert.equal(newsUpdate(before, '[[]]'), undefined)
})

test('A repeated headline and summary merge their references without adding a development', () => {
  const [item] = desk([release, { ...release, sources: [page] }])
  assert.equal(item.parts.length, 1)
  assert.deepEqual(item.parts[0].sources, [page])
})

test('A related event can follow a formerly standalone news item, while an unrelated story stays separate', async () => {
  const topic = { name: 'Scienza', theme: 'Scienza' }
  const main = { model: 'Luna', headline: 'Missione lunare', label: 'La sonda Luna entra in orbita.' }
  const follow = { model: 'Luna', headline: 'Il primo segnale', label: 'La sonda Luna trasmette le prime immagini.' }
  const other = { model: 'Oceano', headline: 'La ricerca marina', label: 'Studio sulla salinità.' }
  const [original] = desk([main], topic)
  const ai = { generate: async () => ({ assignments: [main, follow, other].map((c, id) =>
    ({ id, section: 'Scoperte scientifiche', prior: id ? -1 : 0, thread: id ? 0 : -1 })) }) }
  const clips = await groupHighlights(ai, [main, follow, other], topic.name, prefs, [], [main])
  const items = desk(clips, topic)
  assert.equal(items.length, 2)
  assert.equal(items[0].parts[0].previousId, original.id)
  assert.deepEqual(newsUpdate(items[0], original.version).added, [1])
  assert.equal(items[1].parts[0].title, other.headline)
})

const detail = { title: 'Accesso per gli studenti', text: 'Gli studenti hanno accesso gratuito fino a maggio.',
  evidence: 'Gli studenti potranno usarlo gratuitamente fino al mese di maggio' }
const insights = [detail, detail, { title: 'Altra sezione', text: 'Altre informazioni.', evidence: 'Questa frase non compare nella fonte originale' }]
const expected = [{ title: detail.title, text: detail.text }]

test('Web insights require supporting text in a cited page and never expose validation excerpts', async () => {
  const lookup = Object.assign(async () => [], { headlines: [page] })
  const ai = { generate: async () => ({ articles: [{ ...release, summary: release.label, insights,
    refs: [{ id: 0, quote: 'Il laboratorio ha pubblicato il modello Aurora 3' }] }] }) }
  const [clip] = await webHighlights(lookup, prefs, ['Aurora'], ai)
  assert.deepEqual(insightsFor(clip), expected)
  assert.deepEqual(insightsFor({ ...release, detail: release.label }), [])
  assert.equal(insightsFor({ ...release, detail: 'Il prezzo varia per paese.' })[0].title, 'Costi e condizioni')
})

test('A second chapter cannot substantiate the first development’s insights', () => {
  const evidence = 'Il laboratorio ha pubblicato il modello Aurora 3'
  const video = { text: '', duration: 90, title: 'Aurora 3', chapters: [[0, 'Annuncio'], [15, 'Altra notizia']],
    sources: [], cues: [[0, evidence], [15, detail.evidence]] }
  const rows = [{ model: 'Aurora 3', start: 0, evidence, novelty: release.label, insights }]
  assert.equal(selectClips(rows, video, prefs, [])[0].insights, undefined)
  video.cues[1][0] = 10
  assert.deepEqual(selectClips(rows, video, prefs, [])[0].insights, expected)
})
