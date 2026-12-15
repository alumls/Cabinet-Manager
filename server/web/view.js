// 浏览器复用柜面模板；网页端登录由服务端会话处理。
const root = document.getElementById('app')
const toast = document.getElementById('toast')
const template = fetch('/ui.ttml').then(response => response.text()).then(contents => {
  const xml = new DOMParser().parseFromString('<root xmlns:tt="https://open.feishu.cn">' + contents + '</root>', 'application/xml')
  if (xml.querySelector('parsererror')) throw new Error('页面模板无法解析')
  return xml.documentElement
})

export function showToast(message) {
  clearTimeout(toast.timer)
  toast.textContent = message
  toast.hidden = false
  toast.timer = setTimeout(() => { toast.hidden = true }, 2400)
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
    } else if (name === 'bindchange') {
      element.addEventListener('change', event => page[attr]({
        currentTarget: event.currentTarget, detail: { value: event.currentTarget.value }
      }))
    } else if (name === 'binderror') {
      element.addEventListener('error', event => page[attr](event))
    } else if (name === 'value') {
      element.value = fill(attr, scope)
    } else if (name === 'disabled' || name === 'selected') {
      element[name] = fill(attr, scope) === 'true'
    } else {
      element.setAttribute(name, fill(attr, scope))
    }
  }
  for (const child of node.childNodes) element.append(render(child, scope, page))
  return element
}

function mountHeader(node, page) {
  // Keep the logo and account mounted when only the page content or tabs change.
  const element = render(node, { userPage: true }, page)
  const identity = element.querySelector('.site-identity')
  const top = element.querySelector('.top')
  const titleTemplate = node.querySelector('.settings-title')
  const accountTemplate = node.querySelector('.account-profile')
  const tabsTemplate = node.querySelector('.tabs')
  let settingsTitle = identity.querySelector('.settings-title')
  let account = null
  let navigation = null
  let accountKey = null
  let currentTabs

  function update() {
    const { userPage, profile, tabs } = page.data
    if (userPage && !settingsTitle) {
      settingsTitle = render(titleTemplate, page.data, page)
      identity.append(settingsTitle)
    } else if (!userPage && settingsTitle) {
      settingsTitle.remove()
      settingsTitle = null
    }

    const key = profile ? JSON.stringify([profile.name, profile.initial, profile.roleLabel, profile.avatarUrl]) : null
    if (key !== accountKey) {
      account?.remove()
      account = profile ? render(accountTemplate, page.data, page) : null
      if (account) top.append(account)
      accountKey = key
    }
    account?.setAttribute('aria-current', String(userPage))

    if (userPage || tabs !== currentTabs || !navigation) {
      navigation?.remove()
      navigation = userPage ? null : render(tabsTemplate, page.data, page)
      if (navigation) element.append(navigation)
      currentTabs = tabs
    }
  }

  return { element, update }
}

export async function mountCabinet(page) {
  try {
    const blueprint = await template
    const [headerTemplate, ...sections] = blueprint.children
    const header = mountHeader(headerTemplate, page)
    root.replaceChildren(header.element)
    let pending = false
    let openDialogs = []
    const dialogOrigins = new Map()
    function paint() {
      const dutyScrollTop = page.data.showDuty ? window.scrollY : null
      const active = document.activeElement
      const focusLabel = active?.getAttribute('aria-label')
      const selection = active?.selectionStart
      const last = active?.selectionEnd
      const panels = [...root.querySelectorAll('.panel')].map(panel => panel.scrollTop)
      header.update()
      while (header.element.nextSibling) header.element.nextSibling.remove()
      root.append(...sections.map(section => render(section, page.data, page)))
      root.querySelectorAll('.panel').forEach((panel, index) => { panel.scrollTop = panels[index] || 0 })
      const dialogs = [...root.querySelectorAll('.overlay')]
      const topDialog = dialogs.at(-1)
      const dialogIds = dialogs.map(dialog => dialog.querySelector('.panel').getAttribute('aria-labelledby'))
      const opened = dialogIds.length > openDialogs.length
      const closed = dialogIds.length < openDialogs.length
      if (opened) dialogOrigins.set(dialogIds.at(-1), focusLabel)
      for (const section of root.children) section.inert = Boolean(topDialog && section !== topDialog)
      const restoreLabel = closed ? dialogOrigins.get(openDialogs.at(-1)) : focusLabel
      if (closed) dialogOrigins.delete(openDialogs.at(-1))
      openDialogs = dialogIds
      const focusScope = topDialog || root
      const replacement = restoreLabel && focusScope.querySelector('[aria-label="' + CSS.escape(restoreLabel) + '"]')
      if (!opened && replacement) {
        replacement.focus({ preventScroll: true })
        if (!closed && selection !== undefined && selection !== null) replacement.setSelectionRange(selection, last)
      } else if (opened || closed) {
        topDialog?.querySelector('.close')?.focus({ preventScroll: true })
      }
      if (dutyScrollTop !== null && window.scrollY !== dutyScrollTop) {
        window.scrollTo({ top: dutyScrollTop, behavior: 'instant' })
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

