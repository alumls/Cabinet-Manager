import { DatabaseSync } from 'node:sqlite'
import { readFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { addDays, boundary, monday } from './calendar.mjs'

export const cabinetStates = ['充足', '告急', '无库存', '已下单', '待盘点']
export const reserveStates = ['充足', '告急', '无库存', '已下单', '待盘点']
export const roleLabels = { read: '可读', write: '可写', maintenance: '维护', admin: '管理员' }
const roles = Object.keys(roleLabels)

export function editableRoles(role) {
  const rank = roles.indexOf(role)
  return rank >= roles.indexOf('maintenance') ? roles.slice(0, rank) : []
}

const layout = JSON.parse(readFileSync(new URL('./cabinet.json', import.meta.url), 'utf8'))
const catalog = new Map(layout.flatMap(drawer =>
  drawer.parts.map(part => [part.id, { ...part, drawerId: drawer.id }])
))
const fields = [['cabinet', '柜内'], ['reserve', '备用箱'], ['location', '箱号／位置']]

export function problem(status, message) {
  return Object.assign(new Error(message), { status })
}

export function openStore(filename, roster) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true })
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS parts (
      id TEXT PRIMARY KEY, cabinet TEXT NOT NULL DEFAULT '待盘点',
      reserve TEXT NOT NULL DEFAULT '待盘点', location TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS changes (
      id INTEGER PRIMARY KEY, part_id TEXT NOT NULL, actor TEXT NOT NULL,
      field TEXT NOT NULL, previous TEXT NOT NULL, value TEXT NOT NULL,
      note TEXT NOT NULL, at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS changes_at ON changes(at);
    CREATE TABLE IF NOT EXISTS member_roles (
      open_id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK (role IN ('read', 'write', 'maintenance'))
    );
    CREATE TABLE IF NOT EXISTS feishu_logins (
      open_id TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS feishu_members (
      open_id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar_url TEXT NOT NULL,
      avatar_type TEXT, avatar_data BLOB, active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS duties (
      day TEXT PRIMARY KEY, open_id TEXT NOT NULL, name TEXT NOT NULL,
      completed TEXT, note TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS outbox (
      job TEXT PRIMARY KEY, day TEXT NOT NULL, uuid TEXT NOT NULL,
      recipient TEXT NOT NULL, kind TEXT NOT NULL, message TEXT NOT NULL,
      message_id TEXT, attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0
    );
  `)

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = action()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  transaction(() => {
    const insert = db.prepare('INSERT OR IGNORE INTO parts (id) VALUES (?)')
    for (const id of catalog.keys()) insert.run(id)
  })

  const rosterById = new Map(roster.map(person => [person.openId, person]))
  const rememberLogin = db.prepare('INSERT OR IGNORE INTO feishu_logins (open_id) VALUES (?)')
  const syncedMember = db.prepare('SELECT name, avatar_url, avatar_type FROM feishu_members WHERE open_id = ? AND active = 1')
  const syncedAvatar = db.prepare('SELECT avatar_type AS type, avatar_data AS data FROM feishu_members WHERE open_id = ? AND active = 1 AND avatar_data IS NOT NULL')
  const activeMembers = db.prepare('SELECT open_id FROM feishu_members WHERE active = 1 ORDER BY name, open_id')
  const knownFeishuIds = db.prepare('SELECT open_id FROM feishu_logins UNION SELECT open_id FROM feishu_members')
  const deactivateMember = db.prepare('UPDATE feishu_members SET active = 0 WHERE open_id = ? AND active = 1')
  const saveFeishuMember = db.prepare(`
    INSERT INTO feishu_members (open_id, name, avatar_url, avatar_type, avatar_data)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (open_id) DO UPDATE SET name = excluded.name, active = 1,
      avatar_type = CASE WHEN feishu_members.avatar_url = excluded.avatar_url AND excluded.avatar_data IS NULL
        THEN feishu_members.avatar_type ELSE excluded.avatar_type END,
      avatar_data = CASE WHEN feishu_members.avatar_url = excluded.avatar_url AND excluded.avatar_data IS NULL
        THEN feishu_members.avatar_data ELSE excluded.avatar_data END,
      avatar_url = excluded.avatar_url
  `)
  const getRole = db.prepare('SELECT role FROM member_roles WHERE open_id = ?')
  const setRole = db.prepare(`
    INSERT INTO member_roles (open_id, role) VALUES (?, ?)
    ON CONFLICT (open_id) DO UPDATE SET role = excluded.role
  `)

  function member(openId) {
    if (!openId) return null
    const person = rosterById.get(openId)
    const synced = syncedMember.get(openId)
    if (!person && !synced) return null
    const initialRole = person ? person.role ?? 'write' : 'read'
    const role = initialRole === 'admin' ? 'admin' : getRole.get(openId)?.role ?? initialRole
    const avatarUrl = synced?.avatar_type ? '/api/member-avatar?openId=' + encodeURIComponent(openId) : synced?.avatar_url || ''
    return { openId, name: synced?.name ?? person.name, role, avatarUrl }
  }

  function members() {
    const ids = new Set([...rosterById.keys(), ...activeMembers.all().map(row => row.open_id)])
    return Array.from(ids, member)
  }

  function recordFeishuLogin(openId) {
    rememberLogin.run(openId)
  }

  function feishuSyncIds() {
    return [...new Set([...rosterById.keys(), ...knownFeishuIds.all().map(row => row.open_id)])]
  }

  function hasSavedAvatar(openId, avatarUrl) {
    const saved = syncedMember.get(openId)
    return Boolean(saved?.avatar_type && saved.avatar_url === avatarUrl)
  }

  function memberAvatar(openId) {
    return syncedAvatar.get(openId)
  }

  function syncFeishuMembers(openIds, profiles) {
    const byId = new Map(profiles.map(profile => [profile.openId, profile]))
    transaction(() => {
      for (const id of openIds) {
        const profile = byId.get(id)
        if (!profile) {
          deactivateMember.run(id)
          continue
        }
        saveFeishuMember.run(id, profile.name, profile.avatarUrl, profile.avatar?.type ?? null, profile.avatar?.data ?? null)
      }
    })
  }

  function updateRole(actorId, { openId, role, expectedRole }) {
    if (!roles.includes(role) || !roles.includes(expectedRole)) throw problem(400, '请选择有效的成员权限')
    if (typeof openId !== 'string' || !openId) throw problem(400, '请选择有效的成员')
    return transaction(() => {
      const allowed = editableRoles(member(actorId)?.role)
      if (!allowed.includes(role)) throw problem(403, '你无权授予这项权限')
      const target = member(openId)
      if (!target) throw problem(404, '成员已不在名单中')
      if (!allowed.includes(target.role)) throw problem(403, '你无权修改该成员的权限')
      if (target.role !== expectedRole) throw problem(409, '该成员的权限已变更，请刷新后重试')
      if (target.role !== role) setRole.run(openId, role)
    })
  }

  function drawers() {
    const states = new Map(db.prepare('SELECT * FROM parts').all().map(part => [part.id, part]))
    return layout.map(drawer => ({
      ...drawer, parts: drawer.parts.map(part => ({ ...part, ...states.get(part.id) }))
    }))
  }

  function update(id, data, actor, now) {
    if (!catalog.has(id)) throw problem(404, '找不到这个规格')
    if (!cabinetStates.includes(data.cabinet) || !reserveStates.includes(data.reserve)) {
      throw problem(400, '请选择有效的库存状态')
    }
    const location = readText(data.location, 80, '备用箱位置')
    const note = readText(data.note, 200, '备注')
    if (!Number.isSafeInteger(data.version) || data.version < 0) throw problem(400, '版本无效')
    return transaction(() => {
      const previous = db.prepare('SELECT * FROM parts WHERE id = ?').get(id)
      if (previous.version !== data.version) throw problem(409, '这条记录刚被更新，请刷新后重试')
      const values = { cabinet: data.cabinet, reserve: data.reserve, location }
      const changes = fields.filter(([field]) => previous[field] !== values[field])
      if (changes.length === 0) throw problem(400, '请先修改状态或备用箱位置')
      const insert = db.prepare(`
        INSERT INTO changes (part_id, actor, field, previous, value, note, at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      for (const [field] of changes) insert.run(id, actor.name, field, previous[field], values[field], note, now.toISOString())
      db.prepare(`
        UPDATE parts SET cabinet = ?, reserve = ?, location = ?, version = version + 1 WHERE id = ?
      `).run(values.cabinet, values.reserve, location, id)
      return { ...values, version: previous.version + 1 }
    })
  }

  function events({ before = Number.MAX_SAFE_INTEGER, start = '', end = 'Z', limit = 31 } = {}) {
    const rows = db.prepare(`
      SELECT * FROM changes WHERE id < ? AND at >= ? AND at < ? ORDER BY id DESC LIMIT ?
    `).all(before, start, end, limit)
    return rows.map(row => {
      // 保留已从 Excel 布局移除的物料在旧日志中的位置和规格。
      const [drawerId, kind, spec] = row.part_id.split(':')
      return {
        ...row, part: { drawerId, kind, spec },
        fieldName: fields.find(([field]) => field === row.field)[1]
      }
    })
  }

  const getLastDuty = db.prepare('SELECT * FROM duties ORDER BY day DESC LIMIT 1')
  const getDuty = db.prepare('SELECT * FROM duties WHERE day = ?')
  const saveDuty = db.prepare('INSERT INTO duties (day, open_id, name) VALUES (?, ?, ?)')

  function extendDuties(lastDay, through, save) {
    let last = getLastDuty.get()
    const forecast = new Map()
    for (let date = last ? addDays(last.day, 1) : lastDay; date <= through; date = addDays(date, 1)) {
      const prior = roster.findIndex(person => person.openId === last?.open_id)
      const person = roster[(prior + 1) % roster.length]
      last = { day: date, open_id: person.openId, name: person.name, completed: null }
      if (save) saveDuty.run(date, person.openId, person.name)
      forecast.set(date, last)
    }
    return forecast
  }

  function schedule(today, actor) {
    return transaction(() => {
      extendDuties(today, today, true)
      const start = monday(today)
      const forecast = extendDuties(today, addDays(start, 13), false)
      const days = Array.from({ length: 14 }, (_, index) => {
        const day = addDays(start, index)
        const duty = getDuty.get(day) ?? forecast.get(day)
        if (!duty) return { day, name: '—', completed: null, today: false, mine: false }
        return {
          day, name: duty.name, completed: duty.completed, note: duty.note,
          today: day === today, mine: duty.open_id === actor.openId
        }
      })
      return { today: days.find(day => day.today), current: days.slice(0, 7), next: days.slice(7) }
    })
  }

  function dutyOpenId(day) {
    return getDuty.get(day)?.open_id
  }

  function complete(today, data, actor, now) {
    const note = readText(data.note, 200, '巡检备注')
    return transaction(() => {
      extendDuties(today, today, true)
      const duty = getDuty.get(today)
      if (duty.open_id !== actor.openId) throw problem(403, '只有当天值日人可以提交巡检')
      if (!duty.completed) db.prepare('UPDATE duties SET completed = ?, note = ? WHERE day = ?')
        .run(now.toISOString(), note, today)
    })
  }

  const queue = db.prepare(`
    INSERT OR IGNORE INTO outbox (job, day, uuid, recipient, kind, message)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  const getJob = db.prepare('SELECT job FROM outbox WHERE job = ?')

  function queueNotifications(date, time, options) {
    transaction(() => {
      extendDuties(date, date, true)
      const duty = getDuty.get(date)
      if (time >= options.dailyTime && !getJob.get('daily-' + date)) {
        const instruction = duty.completed ? '你已提交今日巡检。' : '请更新需要补充或已补充的规格，再提交今日巡检。'
        queue.run('daily-' + date, date, randomUUID(), duty.open_id, 'open_id',
          `【螺丝柜值日提醒】${duty.name}，今天（${date}）轮到你巡检。${instruction}\n${options.link}`)
      }
      if (date === monday(date) && time >= options.weeklyTime && !getJob.get('weekly-' + date)) {
        const nextMonday = addDays(date, 7)
        const previousMonday = addDays(date, -7)
        extendDuties(date, addDays(date, 13), true)
        const plan = db.prepare('SELECT day, name FROM duties WHERE day BETWEEN ? AND ? ORDER BY day')
          .all(nextMonday, addDays(date, 13))
        const changes = events({ start: boundary(previousMonday), end: boundary(date), limit: -1 })
        const checks = db.prepare('SELECT COUNT(*) AS total FROM duties WHERE day >= ? AND day < ? AND completed IS NOT NULL')
          .get(previousMonday, date).total
        const cabinet = changes.filter(row => row.field === 'cabinet')
        const shortage = cabinet.filter(row => row.value === '告急')
        const outOfStock = cabinet.filter(row => row.value === '无库存')
        const ordered = cabinet.filter(row => row.value === '已下单')
        const refilled = cabinet.filter(row => ['告急', '无库存', '已下单'].includes(row.previous) && row.value === '充足')
        const reserveCount = changes.length - cabinet.length
        const lines = [
          '【机械组 · 下周螺丝柜值班】', ...plan.map(row => `${row.day}  ${row.name}`),
          '', `【螺丝柜周报 · ${previousMonday} 至 ${addDays(date, -1)}】`,
          `完成巡检 ${checks}/7 天。柜内告急 ${shortage.length} 次、无库存 ${outOfStock.length} 次、补充 ${refilled.length} 次、下单 ${ordered.length} 次。备用箱变更 ${reserveCount} 条。`,
          ...(changes.length === 0 ? ['上周没有状态变更。'] : changes.slice(0, 12).map(row =>
            `${row.part.drawerId} ${row.part.kind} ${row.part.spec} · ${row.fieldName} ${row.previous || '未填写'} → ${row.value || '未填写'}`)),
          ...(changes.length > 12 ? ['其余变更可在小程序「变更日志 → 上周」查看。'] : []),
          options.link
        ]
        queue.run('weekly-' + date, date, randomUUID(), options.chatId, 'chat_id', lines.join('\n'))
      }
    })
  }

  function readyJobs(day, now) {
    return db.prepare(`
      SELECT * FROM outbox WHERE day = ? AND message_id IS NULL AND next_attempt <= ? ORDER BY job
    `).all(day, now)
  }

  function sent(job, messageId) {
    db.prepare('UPDATE outbox SET message_id = ? WHERE job = ?').run(messageId, job)
  }

  function retry(job, now) {
    const delay = Math.min(30, 2 ** job.attempts) * 60_000
    db.prepare('UPDATE outbox SET attempts = attempts + 1, next_attempt = ? WHERE job = ?')
      .run(now + delay, job.job)
  }

  return {
    db, member, members, updateRole, recordFeishuLogin, feishuSyncIds, hasSavedAvatar, memberAvatar, syncFeishuMembers,
    drawers, update, events, schedule, dutyOpenId, complete, queueNotifications, readyJobs, sent, retry
  }
}

export function readText(value, limit, label) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.length > limit) throw problem(400, `${label}最多可填 ${limit} 个字符`)
  return value.trim()
}

