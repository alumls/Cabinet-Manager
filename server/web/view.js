import { cabinetTemplate } from './cabinet-template.js'

const root = document.getElementById('app')
const toast = document.getElementById('toast')

export function showToast(message) {
  clearTimeout(toast.timer)
  toast.textContent = message
  toast.hidden = false
  toast.timer = setTimeout(() => { toast.hidden = true }, 2400)
}

export function mountCabinet(page) {
  try {
    root.replaceChildren()
    const view = cabinetTemplate(root, null, page.data, page)
    const dialogOrigins = new WeakMap()
    let topDialog
    let pending = false

    function paint() {
      const scrollTop = page.data.showDuty ? window.scrollY : null
      const active = document.activeElement
      view.update()

      let nextDialog
      for (const section of root.children) {
        if (section.classList.contains('overlay')) nextDialog = section
      }
      if (nextDialog !== topDialog) {
        const closed = topDialog && !topDialog.isConnected
        const origin = closed ? dialogOrigins.get(topDialog) : active
        if (!closed && nextDialog) dialogOrigins.set(nextDialog, origin)
        topDialog = nextDialog
        for (const section of root.children) section.inert = Boolean(topDialog && section !== topDialog)
        if (closed && origin?.isConnected && (topDialog || root).contains(origin)) {
          origin.focus({ preventScroll: true })
        } else {
          topDialog?.querySelector('.close')?.focus({ preventScroll: true })
        }
      } else if (active?.isConnected && document.activeElement !== active) {
        active.focus({ preventScroll: true })
      }

      if (scrollTop !== null && window.scrollY !== scrollTop) {
        window.scrollTo({ top: scrollTop, behavior: 'instant' })
      }
    }

    root.addEventListener('keydown', event => {
      if (event.key === 'Escape') event.target.closest('.panel')?.querySelector('.close')?.click()
    })
    page.setData = changes => {
      Object.assign(page.data, changes)
      if (!pending) {
        pending = true
        queueMicrotask(() => { pending = false; paint() })
      }
    }
    page.onLoad()
  } catch (error) {
    root.textContent = error.message
  }
}
