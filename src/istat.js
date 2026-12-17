import { Worker, parentPort, workerData } from 'node:worker_threads'

// Only the selected sheet of a linked ISTAT workbook is needed. Treat changes
// in layout or units as missing data, never guess which column to report.
const format = (n, digits) => n.toFixed(digits).replace('.', ',')
const months = 'Gennaio Febbraio Marzo Aprile Maggio Giugno Luglio Agosto Settembre Ottobre Novembre Dicembre'.split(' ')

function accounts(rows) {
  const index = rows.findIndex(row => row[0] === 'Pressione fiscale')
  if (index < 3 || rows[index - 1][0] !== 'Saldo primario / Pil') return
  const years = rows[index - 3].slice(1).map(cell => Number(String(cell).replace(/ \(a\)$/, '')))
  const values = rows[index].slice(1)
  if (years.length < 2 || years.length !== values.length) return
  const series = []
  for (const [i, year] of years.entries()) {
    if (!Number.isInteger(year) || year < 1900 || year > 2100 || (i && year !== years[i - 1] + 1) ||
        !Number.isFinite(values[i]) || values[i] <= 0 || values[i] > 100) return
    series.push(year + ' ' + format(values[i], 1) + '%')
  }
  return 'Tavola 19 · Pressione fiscale in Italia in percentuale del PIL (arrotondata a un decimale). ' + series.reverse().join(', ') + '.'
}

function employment(rows) {
  if (!rows[0]?.[1]?.includes('dati destagionalizzati') || !rows[1]?.[1]?.includes('migliaia di unità') ||
      rows[3]?.[4] !== 'Occupati' || rows[4]?.[4] !== 'Valori assoluti' || rows[5]?.[0]?.trim() !== 'Maschi e Femmine') return
  const points = []
  let year
  for (const [date, month, , , count] of rows.slice(6)) {
    if (!date && !month && !count) break
    if (month === 'Gennaio') year = date
    const previous = points.at(-1)
    const time = year * 12 + months.indexOf(month)
    if (!Number.isInteger(year) || year < 1900 || year > 2100 || !months.includes(month) ||
        (previous && time !== previous.time + 1) || !Number.isFinite(count) || count <= 0) return
    points.push({ time, year, month, count })
  }
  const last = points.at(-1)
  if (!last || points.length < 13) return
  const series = points.filter(p => p.month === last.month && p !== last).slice(-5).map(p => {
    const diff = (last.count - p.count) / 1000
    return p.year + '–' + last.year + ' ' + (diff > 0 ? '+' : '') + format(diff, 1) + ' milioni'
  })
  return 'Tabella 2 · Variazione degli occupati in Italia tra i mesi di ' + last.month.toLowerCase() +
    ' dei rispettivi anni, calcolata sui dati destagionalizzati e arrotondata a un decimale. ' + series.join(', ') + '.'
}

const tables = {
  accounts: { sheet: 'Tavv. 18-19', extract: accounts },
  employment: { sheet: 'Tab2', extract: employment }
}

// Keep binary parsing outside the playback server's event loop.
if (workerData?.istat) {
  const { read, utils } = await import('@e965/xlsx')
  const { sheet, extract } = tables[workerData.istat]
  const book = read(Buffer.from(workerData.bytes), {
    sheets: sheet, sheetRows: 500, cellFormula: false, cellHTML: false
  })
  const data = book.Sheets[sheet]
  parentPort.postMessage(data && !data['!fullref'] ? extract(utils.sheet_to_json(data, { header: 1 })) : undefined)
}

export function readTable(istat, bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { istat, bytes }, resourceLimits: { maxOldGenerationSizeMb: 96 }, env: {}, execArgv: []
    })
    const timer = setTimeout(() => worker.terminate(), 3000)
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}
