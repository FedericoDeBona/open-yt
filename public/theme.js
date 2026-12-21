'use strict'

// Set the palette before the first paint, including on a cold PWA launch.
{
  const key = 'openyt-theme'
  const meta = document.querySelector('meta[name="theme-color"]')
  const graphite = meta.content
  function applyTheme(name) {
    const light = name === 'latte'
    document.documentElement.dataset.theme = light ? 'latte' : 'grafite'
    meta.content = light ? '#eff1f5' : graphite
  }

  try { applyTheme(localStorage.getItem(key)) } catch { applyTheme('grafite') }
  document.addEventListener('DOMContentLoaded', () => {
    const group = document.getElementById('theme-choice')
    for (const radio of group.querySelectorAll('input')) {
      radio.checked = radio.value === document.documentElement.dataset.theme
    }
    group.addEventListener('change', ({ target }) => {
      applyTheme(target.value)
      try { localStorage.setItem(key, target.value) } catch { /* Use the theme for this page only. */ }
    })
  })
}
