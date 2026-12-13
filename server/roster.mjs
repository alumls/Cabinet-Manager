import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { roleLabels } from './store.mjs'

export function readRoster(filename) {
  let source
  try {
    source = readFileSync(filename, 'utf8').replace(/^\uFEFF/, '')
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const list = JSON.parse(source)
  if (!Array.isArray(list)) throw new Error('成员名单必须是 JSON 数组')
  const ids = new Set()
  return list.map(person => {
    const name = typeof person?.name === 'string' ? person.name.trim() : ''
    const openId = person?.openId
    if (!name || typeof openId !== 'string' || !/^ou_[a-zA-Z0-9_-]+$/.test(openId) || ids.has(openId)) {
      throw new Error('成员名单有无效姓名、Open ID 或重复成员')
    }
    if (person.role != null && (typeof person.role !== 'string' || !Object.hasOwn(roleLabels, person.role))) {
      throw new Error(`成员「${name}」的权限无效`)
    }
    ids.add(openId)
    return { ...person, name }
  })
}

export function mergeRosterProfiles(filename, profiles, { onlyMissing = false, initialLoginRole } = {}) {
  const roster = new Map(readRoster(filename).map(person => [person.openId, person]))
  let changed = false
  for (const profile of profiles) {
    const person = roster.get(profile.openId)
    if (person && onlyMissing) continue
    const name = profile.name || person?.name || profile.openId
    if (person?.name === name) continue
    roster.set(profile.openId, person
      ? { ...person, name }
      : {
          name, openId: profile.openId, role: initialLoginRole ?? 'read', source: 'feishu',
          ...(initialLoginRole ? { registeredOnLogin: true } : {})
        })
    changed = true
  }
  const members = [...roster.values()]
  if (changed) writeRoster(filename, members)
  return members
}

export function writeRoster(filename, members) {
  // Replace the file only after the complete JSON has been written beside it.
  const temporary = `${filename}.${randomUUID()}.tmp`
  mkdirSync(dirname(filename), { recursive: true })
  try {
    writeFileSync(temporary, JSON.stringify(members, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    renameSync(temporary, filename)
  } catch (error) {
    try { unlinkSync(temporary) } catch {}
    throw error
  }
}
