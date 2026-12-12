// 浏览器复用柜面模板；网页端登录由服务端会话处理。
const root = document.getElementById('app')
const toast = document.getElementById('toast')
const template = fetch('/ui.ttml').then(response => response.text()).then(contents => {
  const xml = new DOMParser().parseFromString('<root xmlns:tt="https://open.feishu.cn">' + contents + '</root>', 'application/xml')
  if (xml.querySelector('parsererror')) throw new Error('页面模板无法解析')
  return xml.documentElement
})

window.require = () => ({ apiOrigin: '', useWebSession: true })
window.tt = {
  async request(options) {
    try {
      const response = await fetch(options.url, {
        method: options.method, headers: options.header, credentials: 'same-origin',
        body: options.data && JSON.stringify(options.data)
      })
      options.success({ data: await response.json(), statusCode: response.status })
    } catch { options.fail() }
  },
  stopPullDownRefresh() {},
  refreshLogin() { window.location.replace('/') },
  showToast({ title }) {
    clearTimeout(toast.timer)
    toast.textContent = title
    toast.hidden = false
    toast.timer = setTimeout(() => { toast.hidden = true }, 2400)
  }
}

const tags = { view: 'div', text: 'span', image: 'img', 'scroll-view': 'section' }
const interpolation = /{{\s*(!?[a-zA-Z_][\w]*(?:\.\w+)*)\s*}}/g

function value(path, scope) {
  if (path.startsWith('!')) return !value(path.slice(1), scope)
  return path.split('.').reduce((current, key) => current?.[key], scope)
}

function fill(text, scope) {
  return text.replace(interpolation, (_, path) => value(path, scope) ?? '')
}

function render(node, scope, page, skipLoop = false) {
  if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(fill(node.nodeValue, scope))
  if (node.nodeType !== Node.ELEMENT_NODE) return document.createDocumentFragment()
  const loop = node.getAttribute('tt:for')
  if (!skipLoop && loop) {
    const list = value(loop.slice(2, -2), scope) || []
    const itemName = node.getAttribute('tt:for-item') || 'item'
    const fragment = document.createDocumentFragment()
    for (const item of list) fragment.append(render(node, { ...scope, [itemName]: item }, page, true))
    return fragment
  }
  const condition = node.getAttribute('tt:if')
  if (condition && !value(condition.slice(2, -2), scope)) return document.createDocumentFragment()
  const tag = node.localName
  const element = tag === 'block' || tag === 'root'
    ? document.createDocumentFragment() : document.createElement(tags[tag] || tag)
  for (const { name, value: attr } of node.attributes) {
    if (name.includes(':') || name === 'mode' || name === 'scroll-y') continue
    if (name === 'catchtap' || name === 'bindtap') {
      element.addEventListener('click', event => {
        if (name === 'catchtap') event.stopPropagation()
        page[attr](event)
      })
    } else if (name === 'bindinput') {
      const deliver = event => page[attr]({ detail: { value: event.currentTarget.value } })
      element.addEventListener('input', event => { if (!event.isComposing) deliver(event) })
      element.addEventListener('compositionend', deliver)
    } else if (name === 'value') {
      element.value = fill(attr, scope)
    } else if (name === 'disabled') {
      element.disabled = fill(attr, scope) === 'true'
    } else {
      element.setAttribute(name, fill(attr, scope))
    }
  }
  for (const child of node.childNodes) element.append(render(child, scope, page))
  return element
}

window.Page = async page => {
  try {
    const blueprint = await template
    let pending = false
    function paint() {
      const active = document.activeElement
      const focusLabel = active?.getAttribute('aria-label')
      const selection = active?.selectionStart
      const last = active?.selectionEnd
      const panels = [...root.querySelectorAll('.panel')].map(panel => panel.scrollTop)
      root.replaceChildren(render(blueprint, page.data, page))
      root.querySelectorAll('.panel').forEach((panel, index) => { panel.scrollTop = panels[index] || 0 })
      if (focusLabel) {
        const replacement = root.querySelector('[aria-label="' + CSS.escape(focusLabel) + '"]')
        replacement?.focus({ preventScroll: true })
        if (selection !== undefined && selection !== null) replacement?.setSelectionRange(selection, last)
      }
    }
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

