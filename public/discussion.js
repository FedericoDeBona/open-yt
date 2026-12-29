export function discussion({ api, node, render, path, language }) {
  const post = (text, key) => api(path, { method: 'POST', body: { text, key } })
  function composer(key, onSent) {
    const form = node('form', 'comment-form')
    const text = node('textarea', '')
    text.placeholder = key ? 'Scrivi una risposta pubblica…' : 'Scrivi un commento pubblico…'
    text.setAttribute('aria-label', text.placeholder)
    text.maxLength = 10000
    text.required = true
    text.rows = 2
    const button = node('button', 'library-action', key ? 'Pubblica risposta' : 'Pubblica commento')
    const feedback = node('div', 'status')
    feedback.setAttribute('role', 'status')
    form.append(text, button, feedback)
    form.onsubmit = async event => {
      event.preventDefault()
      if (!text.value.trim() || button.disabled) return
      button.disabled = text.disabled = true
      feedback.textContent = 'Pubblicazione…'
      try {
        const item = await post(text.value, key)
        text.value = ''
        feedback.textContent = 'Pubblicato su YouTube'
        onSent(item)
      } catch (error) {
        feedback.textContent = error.message
        if (error.code === 'comment_consent') {
          const link = node('a', 'text-button', 'Autorizza commenti')
          link.href = '/auth/google?renew=1&comments=1'
          link.target = '_blank'
          link.rel = 'noopener'
          feedback.append(link)
        }
      } finally { button.disabled = text.disabled = false }
    }
    return form
  }
  function thread(body, key) {
    const reply = node('button', 'text-button', 'Rispondi')
    const show = node('button', 'text-button', 'Risposte')
    const replies = node('div', 'replies')
    const message = node('div', 'status')
    const form = composer(key, item => {
      seen.add(item.id)
      message.textContent = ''
      replies.prepend(render(item))
      replies.hidden = false
      form.hidden = true
    })
    form.hidden = true
    reply.onclick = () => {
      form.hidden = !form.hidden
      if (!form.hidden) form.querySelector('textarea').focus()
    }
    let next, loaded = false
    const seen = new Set()
    show.onclick = async () => {
      if (loaded && !next) {
        replies.hidden = !replies.hidden
        message.hidden = replies.hidden
        show.textContent = replies.hidden ? 'Risposte' : 'Nascondi risposte'
        return
      }
      show.disabled = true
      const params = new URLSearchParams({ key })
      if (language) params.set('lang', language)
      if (next) params.set('cursor', next)
      try {
        const data = await api(path.replace(/comments$/, 'replies') + '?' + params)
        if (!replies.isConnected) return
        replies.hidden = false
        for (const item of data.items) {
          if (seen.has(item.id)) continue
          seen.add(item.id)
          replies.append(render(item))
        }
        loaded = true
        next = data.next
        message.textContent = replies.childElementCount ? '' : 'Nessuna risposta.'
        show.textContent = next ? 'Altre risposte' : 'Nascondi risposte'
      } catch (error) { message.textContent = error.message }
      finally { show.disabled = false }
    }
    body.append(reply, show, form, replies, message)
  }
  return { composer, thread }
}
