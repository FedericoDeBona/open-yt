// Keep script and region for audio variants, ignoring browser locale extensions.
export function languageTag(value) {
  if (typeof value !== 'string' || !/^[a-z]{2,3}(?:-[a-z]{4})?(?:-[a-z]{2}|-\d{3})?$/i.test(value)) return ''
  try { return new Intl.Locale(value).baseName } catch { return '' }
}

export function languageMatch(candidate, preferred) {
  if (!preferred || !candidate) return 0
  if (candidate === preferred) return 3
  if (candidate.split('-')[0] !== preferred.split('-')[0]) return 0
  if (preferred.startsWith('zh-') && candidate.startsWith('zh-')) {
    return youtubeLanguage(preferred) === youtubeLanguage(candidate) ? 2 : 1
  }
  return candidate.includes('-') ? 1 : 2
}

// YouTube uses region codes for the two Chinese writing systems.
export function youtubeLanguage(tag) {
  if (tag.startsWith('zh')) return /Hant|TW|HK|MO/.test(tag) ? 'zh-TW' : 'zh-CN'
  return tag.split('-')[0]
}

const choices = ('af am ar as az be bg bn bs ca cs da de el en en-GB en-US es es-419 es-ES et eu fa fi fil fr fr-CA ' +
  'ga gl gu he hi hr hu hy id is it ja ka kk km kn ko ky lo lt lv mk ml mn mr ms my ne nl no or pa pl pt pt-BR pt-PT ' +
  'ro ru si sk sl sq sr sv sw ta te th tr uk ur uz vi zh-Hans zh-Hant zu').split(' ')

export function playerLanguage(select, changed) {
  const key = 'openyt-player-language'
  const names = new Intl.DisplayNames('it', { type: 'language' })
  const label = tag => {
    const name = names.of(tag) || tag
    return name.charAt(0).toUpperCase() + name.slice(1)
  }
  const system = () => languageTag(navigator.language?.split('-u-')[0]) || languageTag(navigator.languages?.[0]) || 'it'
  const automatic = new Option('', '')
  const tags = [...new Set([...choices, system()])]
  select.replaceChildren(automatic, ...tags.map(tag => new Option(label(tag), tag))
    .sort((a, b) => a.text.localeCompare(b.text, 'it')))
  const saved = localStorage.getItem(key)
  select.value = tags.includes(saved) ? saved : ''
  const current = () => select.value || system()
  function updateSystem() {
    automatic.text = 'Sistema · ' + label(system())
  }
  updateSystem()
  select.addEventListener('change', () => {
    if (select.value) localStorage.setItem(key, select.value)
    else localStorage.removeItem(key)
    changed(current())
  })
  window.addEventListener('languagechange', () => {
    updateSystem()
    if (!select.value) changed(current())
  })
  return current
}
