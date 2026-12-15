function mountChildren(children, parent, before, scope, page) {
  const updates = []
  for (const child of children) {
    const { update } = child(parent, before, scope, page)
    if (update) updates.push(update)
  }
  return updates
}

function setAttribute(node, name, value) {
  if (name === 'value') {
    if (node.value !== value) node.value = value
  } else if (name === 'disabled' || name === 'selected') {
    node[name] = value === 'true'
  } else {
    node.setAttribute(name, value)
  }
}

const events = {
  bindtap: 'click', catchtap: 'click', bindinput: 'input', bindchange: 'change', binderror: 'error'
}

function listen(node, binding, handler, page) {
  const deliver = event => {
    if (binding === 'catchtap') event.stopPropagation()
    if (binding === 'bindinput' || binding === 'bindchange') {
      if (event.isComposing) return
      page[handler]({ currentTarget: node, detail: { value: node.value } })
    } else {
      page[handler](event)
    }
  }
  node.addEventListener(events[binding], deliver)
  if (binding === 'bindinput') node.addEventListener('compositionend', deliver)
}

export function element(tag, attributes, ...children) {
  const entries = Object.entries(attributes)
  return (parent, before, scope, page) => {
    const node = document.createElement(tag)
    const updates = []
    for (const [name, value] of entries) {
      if (Object.hasOwn(events, name)) {
        listen(node, name, value, page)
      } else if (typeof value === 'function') {
        let previous = value(scope)
        setAttribute(node, name, previous)
        updates.push(() => {
          const next = value(scope)
          if (next === previous) return
          setAttribute(node, name, next)
          previous = next
        })
      } else {
        setAttribute(node, name, value)
      }
    }
    updates.push(...mountChildren(children, node, null, scope, page))
    parent.insertBefore(node, before)
    return {
      node,
      update: updates.length ? () => { for (const update of updates) update() } : undefined
    }
  }
}

export function text(value) {
  return (parent, before, scope) => {
    const dynamic = typeof value === 'function'
    const node = document.createTextNode(dynamic ? value(scope) : value)
    parent.insertBefore(node, before)
    return {
      node,
      update: dynamic ? () => {
        const next = value(scope)
        if (node.data !== next) node.data = next
      } : undefined
    }
  }
}

export function group(...children) {
  return (parent, before, scope, page) => {
    const updates = mountChildren(children, parent, before, scope, page)
    return { update: () => { for (const update of updates) update() } }
  }
}

export function when(condition, mount) {
  return (parent, before, scope, page) => {
    const start = document.createComment('')
    const end = document.createComment('')
    parent.insertBefore(start, before)
    parent.insertBefore(end, before)
    let content
    function update() {
      if (condition(scope)) {
        if (content) content.update?.()
        else content = mount(parent, end, scope, page)
      } else if (content) {
        while (start.nextSibling !== end) start.nextSibling.remove()
        content = undefined
      }
    }
    update()
    return { update }
  }
}

const emptyList = []

export function each(read, alias, keyOf, mount) {
  return (parent, before, scope, page) => {
    const end = document.createComment('')
    parent.insertBefore(end, before)
    let previousList
    let rows = new Map()
    function update() {
      const list = read(scope) ?? emptyList
      if (list === previousList) {
        for (const row of rows.values()) row.update?.()
        return
      }

      const nextRows = new Map()
      const keys = list.map((item, index) => keyOf ? keyOf(item) : index)
      // Give duplicate keys a separate occurrence so they cannot overwrite a mounted row.
      const seen = new Set()
      for (let index = 0; index < keys.length; index += 1) {
        if (seen.has(keys[index])) keys[index] = Symbol()
        seen.add(keys[index])
      }
      for (const [key, row] of rows) {
        if (!seen.has(key)) row.node.remove()
      }
      let cursor = end
      for (let index = list.length - 1; index >= 0; index -= 1) {
        const key = keys[index]
        let row = rows.get(key)
        if (row) {
          row.scope[alias] = list[index]
          row.update?.()
          if (row.node.nextSibling !== cursor) parent.insertBefore(row.node, cursor)
        } else {
          const childScope = Object.create(scope)
          Object.defineProperty(childScope, alias, { value: list[index], writable: true })
          row = { ...mount(parent, cursor, childScope, page), scope: childScope }
        }
        nextRows.set(key, row)
        cursor = row.node
      }
      rows = nextRows
      previousList = list
    }
    update()
    return { update }
  }
}
