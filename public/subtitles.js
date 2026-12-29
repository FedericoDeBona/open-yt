// The audio clock survives picture quality changes. Find the most recent
// cue after a seek, including rolling captions whose time ranges overlap.
export function subtitleAt(cues, time) {
  let low = 0, high = cues.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (cues[mid].start <= time) low = mid + 1
    else high = mid
  }
  const cue = cues[low - 1]
  return cue && time < cue.end ? cue.text : ''
}

export function playerSubtitles(button, line, audio, api, notify) {
  let videoId, lang, request, cues, enabled

  function render() {
    const text = enabled && cues && audio.readyState && !audio.ended ? subtitleAt(cues, audio.currentTime) : ''
    if (line.textContent !== text) line.textContent = text
    line.hidden = !text
  }

  function setEnabled(on) {
    enabled = on
    button.setAttribute('aria-checked', String(on))
    if (!on) {
      request?.abort()
      request = null
    }
    render()
  }

  async function load() {
    const controller = request = new AbortController()
    try {
      const result = await api('/videos/' + videoId + '/subtitles' + (lang ? '?lang=' + lang : ''), { signal: controller.signal })
      if (controller.signal.aborted) return
      cues = result.cues
      request = null
      render()
      if (result.partial) notify('I sottotitoli coprono solo una parte del video.')
    } catch (error) {
      if (controller.signal.aborted) return
      setEnabled(false)
      notify(error.status ? error.message : 'Impossibile caricare i sottotitoli.')
    }
  }

  button.addEventListener('click', () => {
    if (!videoId) return
    setEnabled(!enabled)
    if (enabled && !cues) load()
  })
  for (const event of ['loadedmetadata', 'timeupdate', 'seeking', 'seeked', 'ended']) {
    audio.addEventListener(event, () => { if (enabled) render() })
  }

  return (id, language, keepEnabled = false) => {
    const reload = keepEnabled && enabled && id === videoId
    videoId = id
    lang = language
    cues = null
    button.title = 'Sottotitoli'
    button.disabled = !id
    setEnabled(false)
    if (reload) {
      setEnabled(true)
      load()
    }
  }
}
