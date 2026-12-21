import { uiPoint, uiRect } from './orientation.js'

// One anchored menu for a button, right click or long press. Inside an open
// dialog the menu must be a descendant to remain interactive in the top layer.
let dispose
export function showActionMenu(menu, anchor, point = null) {
  if (menu.open && anchor.getAttribute('aria-expanded') === 'true') return menu.close()
  dispose?.()
  const parent = anchor.closest('dialog:modal')
  const home = menu.parentElement
  if (parent) parent.append(menu)
  const controller = new AbortController()
  const { signal } = controller
  const upright = !!document.body.dataset.upright
  const height = upright ? innerWidth : innerHeight
  const width = upright ? innerHeight : innerWidth
  const box = uiRect(anchor)
  const press = point && uiPoint(point)
  const edge = 10
  const bottom = (press?.clientY ?? box.bottom) + 6
  const top = (press?.clientY ?? box.top) - 6
  const above = top - edge
  const below = height - edge - bottom
  menu.classList.add('contextual')
  menu.style.maxHeight = Math.min(height - 2 * edge, Math.max(above, below, 230)) + 'px'
  menu.show()
  function place() {
    const up = menu.offsetHeight > below && above > below
    const left = press?.clientX ?? box.right - menu.offsetWidth
    const y = up ? top - menu.offsetHeight : bottom
    menu.style.top = Math.max(edge, Math.min(y, height - menu.offsetHeight - edge)) + 'px'
    menu.style.left = Math.max(edge, Math.min(left, width - menu.offsetWidth - edge)) + 'px'
    menu.style.transformOrigin = up ? 'bottom right' : 'top right'
  }
  place()
  const resize = new ResizeObserver(place)
  resize.observe(menu)
  anchor.setAttribute('aria-expanded', 'true')
  function outside(event) {
    if (!menu.contains(event.target) && !anchor.contains(event.target)) menu.close()
  }
  document.addEventListener('pointerdown', outside, { capture: true, signal })
  document.addEventListener('focusin', outside, { signal })
  document.addEventListener('scroll', () => {
    const current = uiRect(anchor)
    if (!anchor.isConnected || Math.abs(current.top - box.top) > 1 || Math.abs(current.left - box.left) > 1) menu.close()
  }, { capture: true, signal })
  window.addEventListener('resize', () => menu.close(), { signal })
  parent?.addEventListener('close', () => menu.close(), { signal })
  menu.addEventListener('keydown', event => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = [...menu.querySelectorAll('button:enabled, a[href]')].filter(el => el.offsetWidth && !el.hasAttribute('data-close'))
    if (!items.length) return
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    const index = (items.indexOf(document.activeElement) + step + items.length) % items.length
    items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : index].focus()
  }, { signal })
  dispose = () => {
    dispose = null
    controller.abort()
    resize.disconnect()
    if (menu.open && !menu.matches(':modal')) menu.close()
    if (parent) home.append(menu)
    anchor.setAttribute('aria-expanded', 'false')
    for (const prop of ['top', 'left', 'max-height', 'transform-origin']) menu.style.removeProperty(prop)
  }
  menu.addEventListener('close', () => {
    if (!menu.open || menu.matches(':modal')) dispose()
  }, { signal })
}
