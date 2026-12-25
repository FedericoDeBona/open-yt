export const sentencesOf = text => text.replace(/, mentre (?=[A-ZÀ-Ú])/gu, '. ').split(/(?<=[.!?]) (?=[A-ZÀ-Ú])/u)

export function * chunks(rows, size, budget = 42000) {
  let batch = [], length = 0
  for (const row of rows) {
    const n = size(row)
    if (batch.length && length + n > budget) {
      yield batch
      batch = []
      length = 0
    }
    length += n
    batch.push(row)
  }
  if (batch.length) yield batch
}
