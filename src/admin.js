import { approvePair } from './state.js'

const [command, code] = process.argv.slice(2)
if (command !== 'approve' || !/^[a-f0-9]{6}$/i.test(code || '')) {
  console.error('Uso: node src/admin.js approve CODICE')
  process.exitCode = 1
} else {
  try {
    approvePair(code)
    console.log('Accesso autorizzato per questo browser.')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
