export function subtitles({ api, node, clock, seek, time, closeSettings }) {
  const panel = document.querySelector('#transcript')
  const overlay = document.querySelector('#caption-line')
  const language = document.querySelector('#caption-language')
  const lines = document.querySelector('#transcript-lines')
  const status = document.querySelector('#caption-status')
  const toggle = document.querySelector('#toggle-captions')
  const settings = document.querySelector('#caption-settings')
  const trigger = document.querySelector('#show-transcript')
  let video, cues, enabled, current, generation = 0

  function setEnabled(on) {
    enabled = on
    toggle.setAttribute('aria-pressed', String(on))
    toggle.textContent = on ? 'Disattiva sottotitoli' : 'Attiva sottotitoli'
    settings.querySelector('strong').textContent = on ? 'Sì' : 'No'
    sync()
  }
  function sync() {
    if (!cues) return
    const position = time()
    let lo = 0, hi = cues.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (cues[mid].start <= position) lo = mid + 1
      else hi = mid
    }
    const index = lo && position < cues[lo - 1].end ? lo - 1 : -1
    if (current !== index) {
      lines.children[current]?.removeAttribute('aria-current')
      lines.children[index]?.setAttribute('aria-current', 'true')
      current = index
    }
    const text = enabled && index >= 0 ? cues[index].text : ''
    if (overlay.textContent !== text) overlay.textContent = text
  }
  async function load(track) {
    const request = ++generation
    status.textContent = 'Caricamento sottotitoli…'
    language.disabled = toggle.disabled = true
    try {
      const data = await api('/videos/' + video + '/subtitles' + (track ? '?language=' + encodeURIComponent(track) : ''))
      if (generation !== request) return
      language.replaceChildren(...data.tracks.map(item => new Option(item.label, item.id)))
      language.value = data.selected
      language.dataset.selected = data.selected
      language.hidden = toggle.hidden = false
      cues = data.cues
      current = -1
      lines.replaceChildren(...cues.map(cue => {
        const button = node('button', 'cue')
        button.append(node('span', '', clock(cue.start)), document.createTextNode(cue.text))
        button.onclick = () => { panel.close(); seek(cue.start) }
        return button
      }))
      status.textContent = data.partial ? 'Trascrizione parziale' : ''
      setEnabled(true)
      if (panel.open) lines.children[current]?.scrollIntoView({ block: 'center' })
    } catch (error) {
      if (request !== generation) return
      status.textContent = error.message
      language.value = language.dataset.selected || ''
      const retry = node('button', 'text-button', 'Riprova')
      retry.onclick = () => load(track)
      status.append(retry)
    } finally {
      if (request === generation) language.disabled = toggle.disabled = false
    }
  }
  language.onchange = () => load(language.value)
  toggle.onclick = () => setEnabled(!enabled)
  settings.onclick = trigger.onclick = () => {
    closeSettings()
    panel.showModal()
    if (!cues) load()
    else lines.children[current]?.scrollIntoView({ block: 'center' })
  }
  for (const media of document.querySelectorAll('#video, #audio')) {
    media.addEventListener('timeupdate', sync)
    media.addEventListener('seeked', sync)
  }
  return id => {
    if (video === id) return
    generation++
    video = id
    cues = null
    panel.close()
    setEnabled(false)
    language.hidden = toggle.hidden = true
    lines.replaceChildren()
    overlay.textContent = ''
  }
}
