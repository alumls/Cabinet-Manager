import { DatabaseSync } from 'node:sqlite'
import { readFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { addDays, boundary, inspectionDeadline, localClock, monday, validDay, weekday } from './calendar.mjs'
import { allWeekdays } from './config.mjs'

export const cabinetStates = ['充足', '告急', '无库存', '已下单', '待盘点']
const defaultDrawerState = '待盘点'
export const drawerStates = ['正常', '螺丝混在一起了QAQ', defaultDrawerState]
export const roleLabels = { read: '可读', write: '可写', maintenance: '维护', admin: '管理员' }
export const feedbackLimit = 1000
const roles = Object.keys(roleLabels)

export function editableRoles(role) {
  const rank = roles.indexOf(role)
  return rank >= roles.indexOf('maintenance') ? roles.slice(0, rank) : []
}

const layout = JSON.parse(readFileSync(new URL('./cabinet.json', import.meta.url), 'utf8'))
const drawerIds = new Set(layout.map(drawer => drawer.id))
const catalog = new Map(layout.flatMap(drawer =>
  drawer.parts.map(part => [part.id, { ...part, drawerId: drawer.id }])
))

export function problem(status, message) {
  return Object.assign(new Error(message), { status })
}

export function openStore(filename, { readRoster, writeRoster }, dutySchedule = { enabled: true, weekdays: allWeekdays }) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true })
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS parts (
      id TEXT PRIMARY KEY, cabinet TEXT NOT NULL DEFAULT '待盘点',
      version INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS changes (
      id INTEGER PRIMARY KEY, part_id TEXT NOT NULL, actor TEXT NOT NULL,
      field TEXT NOT NULL, previous TEXT NOT NULL, value TEXT NOT NULL,
      note TEXT NOT NULL, at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS changes_at ON changes(at);
    CREATE TABLE IF NOT EXISTS drawer_statuses (
      drawer_id TEXT PRIMARY KEY, status TEXT NOT NULL, version INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_roles (
      open_id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK (role IN ('read', 'write', 'maintenance'))
    );
    CREATE TABLE IF NOT EXISTS app_migrations (
      name TEXT PRIMARY KEY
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
    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY, open_id TEXT NOT NULL, request_id TEXT NOT NULL,
      author TEXT NOT NULL, message TEXT NOT NULL, at TEXT NOT NULL,
      UNIQUE (open_id, request_id)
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

  const rememberLogin = db.prepare('INSERT OR IGNORE INTO feishu_logins (open_id) VALUES (?)')
  const savedMember = db.prepare('SELECT avatar_url, avatar_type, active FROM feishu_members WHERE open_id = ?')
  const savedAvatar = db.prepare('SELECT avatar_type AS type, avatar_data AS data FROM feishu_members WHERE open_id = ? AND avatar_data IS NOT NULL')
  const savedProfiles = db.prepare('SELECT open_id AS openId, name FROM feishu_members ORDER BY name, open_id')
  const knownFeishuIds = db.prepare('SELECT open_id FROM feishu_logins UNION SELECT open_id FROM feishu_members')
  const deactivateMember = db.prepare('UPDATE feishu_members SET active = 0 WHERE open_id = ? AND active = 1')
  const saveFeishuMember = db.prepare(`
    INSERT INTO feishu_members (open_id, name, avatar_url, avatar_type, avatar_data, active)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (open_id) DO UPDATE SET
      name = COALESCE(NULLIF(excluded.name, ''), feishu_members.name),
      active = MAX(feishu_members.active, excluded.active),
      avatar_type = COALESCE(excluded.avatar_type, feishu_members.avatar_type),
      avatar_data = COALESCE(excluded.avatar_data, feishu_members.avatar_data),
      avatar_url = CASE WHEN excluded.avatar_data IS NULL THEN feishu_members.avatar_url ELSE excluded.avatar_url END
  `)
  const getRole = db.prepare('SELECT role FROM member_roles WHERE open_id = ?')
  const setRole = db.prepare(`
    INSERT INTO member_roles (open_id, role) VALUES (?, ?)
    ON CONFLICT (open_id) DO UPDATE SET role = excluded.role
  `)

  function migrateMemberRoles() {
    if (!writeRoster) return
    transaction(() => {
      const migration = 'member-roles-to-roster'
      if (db.prepare('SELECT name FROM app_migrations WHERE name = ?').get(migration)) return
      const overrides = new Map(db.prepare('SELECT open_id, role FROM member_roles').all().map(row => [row.open_id, row.role]))
      let changed = false
      const roster = readRoster().map(person => {
        const role = overrides.get(person.openId)
        if (!role || person.role != null) return person
        changed = true
        return { ...person, role }
      })
      if (changed) writeRoster(roster)
      db.prepare('INSERT INTO app_migrations (name) VALUES (?)').run(migration)
    })
  }

  function memberProfile(person) {
    if (!person) return null
    const { openId } = person
    const saved = savedMember.get(openId)
    if (person.source === 'feishu' && person.registeredOnLogin !== true && saved?.active !== 1) return null
    const rosterRole = person.role ?? (person.source === 'feishu' ? 'read' : 'write')
    const role = writeRoster || rosterRole === 'admin' ? rosterRole : getRole.get(openId)?.role ?? rosterRole
    const avatarUrl = saved?.avatar_type ? '/api/member-avatar?openId=' + encodeURIComponent(openId) : ''
    return { openId, name: person.name, role, avatarUrl }
  }

  function member(openId) {
    return openId ? memberProfile(readRoster().find(person => person.openId === openId)) : null
  }

  function members() {
    return readRoster().map(memberProfile).filter(Boolean)
  }

  function saveProfile(profile, active) {
    saveFeishuMember.run(profile.openId, profile.name, profile.avatarUrl, profile.avatar?.type ?? null, profile.avatar?.data ?? null, active)
  }

  function recordFeishuLogin(profile) {
    transaction(() => {
      rememberLogin.run(profile.openId)
      saveProfile(profile, 0)
    })
  }

  function savedFeishuProfiles() {
    return savedProfiles.all()
  }

  function feishuSyncIds() {
    return [...new Set([...readRoster().map(person => person.openId), ...knownFeishuIds.all().map(row => row.open_id)])]
  }

  function hasSavedAvatar(openId, avatarUrl) {
    const saved = savedMember.get(openId)
    return Boolean(saved?.avatar_type && saved.avatar_url === avatarUrl)
  }

  function memberAvatar(openId) {
    return member(openId) ? savedAvatar.get(openId) : undefined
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
        saveProfile(profile, 1)
      }
    })
  }

  function updateRole(actorId, { openId, role, expectedRole }) {
    if (!roles.includes(role) || !roles.includes(expectedRole)) throw problem(400, '请选择有效的成员权限')
    if (typeof openId !== 'string' || !openId) throw problem(400, '请选择有效的成员')
    transaction(() => {
      const roster = readRoster()
      const allowed = editableRoles(memberProfile(roster.find(person => person.openId === actorId))?.role)
      if (!allowed.includes(role)) throw problem(403, '你无权授予这项权限')
      const target = memberProfile(roster.find(person => person.openId === openId))
      if (!target) throw problem(404, '成员已不在名单中')
      if (!allowed.includes(target.role)) throw problem(403, '你无权修改该成员的权限')
      if (target.role !== expectedRole) throw problem(409, '该成员的权限已变更，请刷新后重试')
      if (target.role !== role) {
        if (writeRoster) {
          writeRoster(roster.map(person => person.openId === openId ? { ...person, role } : person))
        } else {
          setRole.run(openId, role)
        }
      }
    })
    const updated = member(openId)
    if (!updated) throw problem(404, '成员已不在名单中')
    return updated.role
  }

  function drawers() {
    const states = new Map(db.prepare('SELECT id, cabinet, version FROM parts').all().map(part => [part.id, part]))
    const drawerStatuses = new Map(db.prepare('SELECT drawer_id, status, version AS statusVersion FROM drawer_statuses').all()
      .map(({ drawer_id, ...status }) => [drawer_id, status]))
    return layout.map(drawer => ({
      ...drawer, status: defaultDrawerState, statusVersion: 0, ...drawerStatuses.get(drawer.id),
      parts: drawer.parts.map(part => ({ ...part, ...states.get(part.id) }))
    }))
  }

  function updateDrawer({ id, status, statusVersion, note }, actor, now) {
    if (!drawerIds.has(id)) throw problem(404, '找不到这个抽屉')
    if (!drawerStates.includes(status)) throw problem(400, '请选择有效的抽屉状态')
    if (!Number.isSafeInteger(statusVersion) || statusVersion < 0) throw problem(400, '版本无效')
    const savedNote = readText(note, 200, '备注')
    return transaction(() => {
      const previous = db.prepare('SELECT status, version FROM drawer_statuses WHERE drawer_id = ?').get(id)
      if ((previous?.version ?? 0) !== statusVersion) throw problem(409, '抽屉状态已更新，请刷新后重试')
      const previousStatus = previous?.status ?? defaultDrawerState
      if (previousStatus === status) return { status, statusVersion }
      const nextVersion = statusVersion + 1
      db.prepare(`
        INSERT INTO drawer_statuses (drawer_id, status, version) VALUES (?, ?, ?)
        ON CONFLICT(drawer_id) DO UPDATE SET status = excluded.status, version = excluded.version
      `).run(id, status, nextVersion)
      db.prepare(`
        INSERT INTO changes (part_id, actor, field, previous, value, note, at)
        VALUES (?, ?, 'drawer', ?, ?, ?, ?)
      `).run(id, actor.name, previousStatus, status, savedNote, now.toISOString())
      return { status, statusVersion: nextVersion }
    })
  }

  function update(id, data, actor, now) {
    if (!catalog.has(id)) throw problem(404, '找不到这个规格')
    const { cabinet, version } = data
    if (!cabinetStates.includes(cabinet)) throw problem(400, '请选择有效的库存状态')
    const note = readText(data.note, 200, '备注')
    if (!Number.isSafeInteger(version) || version < 0) throw problem(400, '版本无效')
    return transaction(() => {
      const previous = db.prepare('SELECT cabinet, version FROM parts WHERE id = ?').get(id)
      if (previous.version !== version) throw problem(409, '这条记录刚被更新，请刷新后重试')
      if (previous.cabinet === cabinet) throw problem(400, '请先修改柜内状态')
      db.prepare(`
        INSERT INTO changes (part_id, actor, field, previous, value, note, at)
        VALUES (?, ?, 'cabinet', ?, ?, ?, ?)
      `).run(id, actor.name, previous.cabinet, cabinet, note, now.toISOString())
      db.prepare('UPDATE parts SET cabinet = ?, version = version + 1 WHERE id = ?').run(cabinet, id)
      return { cabinet, version: version + 1 }
    })
  }

  function events({ before = Number.MAX_SAFE_INTEGER, start = '', end = 'Z', limit = 31 } = {}) {
    const rows = db.prepare(`
      SELECT * FROM changes WHERE field IN ('cabinet', 'drawer') AND id < ? AND at >= ? AND at < ? ORDER BY id DESC LIMIT ?
    `).all(before, start, end, limit)
    return rows.map(row => {
      if (row.field === 'drawer') return { ...row, fieldName: '抽屉状态' }
      // 保留已从 Excel 布局移除的物料在旧日志中的位置和规格。
      const [drawerId, kind, spec] = row.part_id.split(':')
      return {
        ...row, part: { drawerId, kind, spec },
        fieldName: '柜内'
      }
    })
  }

  const insertFeedback = db.prepare(`
    INSERT INTO feedback (open_id, request_id, author, message, at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (open_id, request_id) DO NOTHING
  `)
  const findFeedback = db.prepare('SELECT id, message FROM feedback WHERE open_id = ? AND request_id = ?')
  const feedbackPage = db.prepare('SELECT id, author, message, at FROM feedback WHERE id < ? ORDER BY id DESC LIMIT ?')

  function addFeedback({ requestId, message }, actor, now) {
    const text = readText(message, feedbackLimit, '反馈内容')
    if (!text) throw problem(400, '请填写反馈内容')
    if (typeof requestId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) {
      throw problem(400, '反馈提交标识无效，请重新打开表单')
    }
    insertFeedback.run(actor.openId, requestId, actor.name, text, now.toISOString())
    const saved = findFeedback.get(actor.openId, requestId)
    if (saved.message !== text) throw problem(409, '这条反馈已提交，请重新打开表单')
    return saved.id
  }

  function listFeedback(before = Number.MAX_SAFE_INTEGER) {
    const pageSize = 20
    const rows = feedbackPage.all(before, pageSize + 1)
    return { items: rows.slice(0, pageSize), next: rows.length > pageSize ? rows[pageSize - 1].id : null }
  }

  const previousDuty = db.prepare('SELECT day, open_id FROM duties WHERE day < ? ORDER BY day DESC LIMIT 1')
  const previousAssignedDuty = db.prepare("SELECT open_id FROM duties WHERE day < ? AND open_id <> '' ORDER BY day DESC LIMIT 1")
  const getDuty = db.prepare('SELECT * FROM duties WHERE day = ?')
  const listDutyDays = db.prepare("SELECT day, completed FROM duties WHERE day >= ? AND day < ? AND open_id <> '' ORDER BY day")
  const saveDuty = db.prepare('INSERT INTO duties (day, open_id, name) VALUES (?, ?, ?)')
  const setManualDuty = db.prepare(`
    INSERT INTO duties (day, open_id, name) VALUES (?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET open_id = excluded.open_id, name = excluded.name, note = ''
  `)
  const saveInspection = db.prepare('UPDATE duties SET completed = ?, note = ? WHERE day = ?')
  const clearPendingReminder = db.prepare('DELETE FROM outbox WHERE job = ? AND message_id IS NULL')
  const dutyDays = new Set(dutySchedule.weekdays)

  function extendDuties(roster, lastDay, through, save) {
    const forecast = new Map()
    const dutyRoster = roster.filter(person => person.source !== 'feishu')
    if (!dutySchedule.enabled || !dutyRoster.length) return forecast
    const previous = previousDuty.get(lastDay)
    let lastOpenId = previous?.open_id || previousAssignedDuty.get(lastDay)?.open_id
    for (let date = previous ? addDays(previous.day, 1) : lastDay; date <= through; date = addDays(date, 1)) {
      const existing = getDuty.get(date)
      if (existing) {
        if (existing.open_id) lastOpenId = existing.open_id
        continue
      }
      if (!dutyDays.has(weekday(date))) continue
      const prior = dutyRoster.findIndex(person => person.openId === lastOpenId)
      const person = dutyRoster[(prior + 1) % dutyRoster.length]
      lastOpenId = person.openId
      if (save) saveDuty.run(date, person.openId, person.name)
      forecast.set(date, { day: date, open_id: person.openId, name: person.name, completed: null })
    }
    return forecast
  }

  function schedule(today, actor, now = new Date()) {
    return transaction(() => {
      const roster = readRoster()
      const rosterById = new Map(roster.map(person => [person.openId, person]))
      const canEdit = editableRoles(actor.role).length > 0
      const at = now.toISOString()
      const yesterday = addDays(today, -1)
      const yesterdayDeadline = inspectionDeadline(yesterday)
      extendDuties(roster, today, today, true)
      const start = monday(today)
      const lastDay = addDays(start, 13)
      const forecast = extendDuties(roster, today, lastDay, false)
      const days = Array.from({ length: 14 }, (_, index) => {
        const day = addDays(start, index)
        const saved = getDuty.get(day)
        const duty = saved ?? forecast.get(day)
        const currentName = day >= today && duty ? rosterById.get(duty.open_id)?.name : undefined
        return {
          day, name: duty?.open_id ? currentName ?? duty.name : '—', completed: duty?.completed ?? null,
          note: duty?.completed ? duty.note : undefined,
          scheduled: Boolean(duty?.open_id), deadline: duty?.open_id ? inspectionDeadline(day) : null,
          avatarUrl: dutyAvatarUrl(day, duty), today: day === today, mine: duty?.open_id === actor.openId,
          edit: canEdit && day >= today && !saved?.completed ? {
            openId: duty?.open_id ?? null, expectedOpenId: saved?.open_id ?? null
          } : undefined
        }
      })
      const inspectionDays = at < yesterdayDeadline ? [yesterday, today] : [today]
      const inspections = canBeOnDuty(actor) ? inspectionDays.map(day => getDuty.get(day))
        .filter(duty => duty?.open_id === actor.openId)
        .map(duty => ({
          day: duty.day, name: rosterById.get(duty.open_id)?.name ?? duty.name,
          deadline: inspectionDeadline(duty.day), completed: duty.completed, note: duty.note
        })) : []
      return {
        today: days.find(day => day.today), current: days.slice(0, 7), next: days.slice(7),
        now: at, lastDay, inspections, refreshAt: at < yesterdayDeadline ? yesterdayDeadline : boundary(addDays(today, 1)),
        members: canEdit ? roster.map(memberProfile).filter(canBeOnDuty).map(({ openId, name, avatarUrl, role }) => ({
          openId, name, avatarUrl, roleLabel: roleLabels[role]
        })) : undefined
      }
    })
  }

  function canBeOnDuty(person) {
    return person?.role === 'write' || editableRoles(person?.role).length > 0
  }

  function changeDuty(today, { day, openId, expectedOpenId }) {
    if (!validDay(day) || typeof openId !== 'string' || (expectedOpenId !== null && typeof expectedOpenId !== 'string')) {
      throw problem(400, '请选择有效的值日日期和人员')
    }
    if (day < today || day > addDays(monday(today), 13)) throw problem(409, '只能编辑今天至下周日的排班')
    transaction(() => {
      const saved = getDuty.get(day)
      if (saved?.completed) throw problem(409, '当天已完成巡检，不能修改值日人')
      if ((saved?.open_id ?? null) !== expectedOpenId) throw problem(409, '排班已更新，请重新打开编辑')
      const person = openId ? member(openId) : null
      if (openId && !canBeOnDuty(person)) throw problem(400, '请选择有可写权限的成员')
      if (saved?.open_id === openId) return
      setManualDuty.run(day, openId, person?.name ?? '—')
      clearPendingReminder.run('daily-' + day)
    })
  }

  function dutyOpenId(day) {
    return getDuty.get(day)?.open_id || undefined
  }

  function dutyAvatarUrl(day, duty) {
    const openId = duty?.open_id
    const profile = openId ? savedMember.get(openId) : null
    if (!profile?.avatar_type) return ''
    const version = createHash('sha256').update(JSON.stringify([openId, profile.avatar_url])).digest('hex').slice(0, 12)
    return '/api/duty/avatar?' + new URLSearchParams({ day, v: version })
  }

  function dutyOn(day, today) {
    return getDuty.get(day) ?? (day >= today ? extendDuties(readRoster(), today, day, false).get(day) : undefined)
  }

  function dutyAvatar(day, today) {
    const duty = dutyOn(day, today)
    return duty?.open_id ? savedAvatar.get(duty.open_id) : undefined
  }

  function dutyDaysBetween(start, end, today) {
    const days = listDutyDays.all(start, end)
    const through = addDays(end, -1)
    if (through >= today) {
      for (const duty of extendDuties(readRoster(), today, through, false).values()) {
        if (duty.day >= start) days.push({ day: duty.day, completed: null })
      }
    }
    return days.sort((a, b) => a.day.localeCompare(b.day)).map(duty => ({ ...duty, deadline: inspectionDeadline(duty.day) }))
  }

  function dutyDayDetails(day, before, today) {
    const duty = dutyOn(day, today)
    const pageSize = before === undefined ? 5 : 10
    const changes = events({ before, start: boundary(day), end: boundary(addDays(day, 1)), limit: pageSize + 1 })
    return {
      day, name: duty?.open_id ? duty.name : '—', scheduled: Boolean(duty?.open_id), avatarUrl: dutyAvatarUrl(day, duty),
      completed: duty?.completed ?? null, note: duty?.completed ? duty.note : '',
      deadline: duty?.open_id ? inspectionDeadline(day) : null,
      changes: changes.slice(0, pageSize), next: changes.length > pageSize ? changes[pageSize - 1].id : null
    }
  }

  function updateInspection({ day, action = 'submit', note, expectedCompleted, expectedNote }, actor, now) {
    if (!validDay(day)) throw problem(400, '巡检日期无效')
    if (!['submit', 'edit', 'withdraw'].includes(action)) throw problem(400, '巡检操作无效')
    const at = now.toISOString()
    if (at < boundary(day) || at >= inspectionDeadline(day)) throw problem(409, '巡检可在排班当天 00:00 至次日 04:00 前提交或编辑')
    const savedNote = action === 'withdraw' ? null : readText(note, 200, '巡检备注')
    const submitting = action === 'submit'
    return transaction(() => {
      if (day === localClock(now).date) extendDuties(readRoster(), day, day, true)
      const duty = getDuty.get(day)
      if (duty?.open_id !== actor.openId) throw problem(403, '只有该日期的值日人可以提交或编辑巡检')
      if (submitting && expectedCompleted === undefined && duty.completed) return
      const stale = (!submitting || expectedCompleted !== undefined) &&
        (duty.completed !== expectedCompleted || duty.note !== expectedNote)
      if (stale || submitting === Boolean(duty.completed)) throw problem(409, '巡检记录已更新，请重新打开巡检面板')
      const completed = { submit: at, edit: duty.completed, withdraw: null }[action]
      saveInspection.run(completed, savedNote ?? duty.note, day)
    })
  }

  const queue = db.prepare(`
    INSERT OR IGNORE INTO outbox (job, day, uuid, recipient, kind, message)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  const getJob = db.prepare('SELECT message, message_id FROM outbox WHERE job = ?')
  const updatePendingMessage = db.prepare('UPDATE outbox SET message = ? WHERE job = ? AND message_id IS NULL')

  function queueNotifications(date, time, { dailyReminder, weeklyReport, chatId, link }) {
    transaction(() => {
      const roster = readRoster()
      extendDuties(roster, date, date, true)
      const duty = getDuty.get(date)
      if (duty?.open_id && dailyReminder.enabled && time >= dailyReminder.time && !getJob.get('daily-' + date)) {
        const instruction = duty.completed ? '你已提交今日巡检。' : '请更新需要补充或已补充的规格，再提交今日巡检。'
        queue.run('daily-' + date, date, randomUUID(), duty.open_id, 'open_id',
          `【螺丝柜值日提醒】${duty.name}，今天（${date}）轮到你巡检。${instruction}\n${link}`)
      }
      if (!weeklyReport.enabled || weekday(date) !== weeklyReport.weekday || time < weeklyReport.time) return
      const currentMonday = monday(date)
      const weeklyJob = 'weekly-' + currentMonday
      const existingWeekly = getJob.get(weeklyJob)
      const outdatedWeekly = existingWeekly?.message_id === null && existingWeekly.message.includes('。备用箱变更 ')
      if (!existingWeekly || outdatedWeekly) {
        const previousMonday = addDays(currentMonday, -7)
        const nextWeekLines = []
        if (weeklyReport.includeNextWeekDuty) {
          const nextMonday = addDays(currentMonday, 7)
          const nextSunday = addDays(currentMonday, 13)
          extendDuties(roster, date, nextSunday, true)
          const plan = db.prepare('SELECT day, open_id, name FROM duties WHERE day BETWEEN ? AND ? ORDER BY day').all(nextMonday, nextSunday)
          nextWeekLines.push('【机械组 · 下周螺丝柜值班】', ...(plan.length ? plan.map(row => `${row.day}  ${row.open_id ? row.name : '—'}`) : ['下周暂无排班。']), '')
        }
        const changes = events({ start: boundary(previousMonday), end: boundary(currentMonday), limit: -1 })
        const previousWeekDuties = db.prepare('SELECT day, open_id, completed FROM duties WHERE day >= ? AND day < ?').all(previousMonday, currentMonday)
        const scheduled = previousWeekDuties.filter(duty => duty.open_id)
        const completed = scheduled.filter(duty => duty.completed).length
        const skippedDays = previousWeekDuties.filter(duty => !duty.open_id && dutyDays.has(weekday(duty.day))).length
        const scheduledDays = Math.max(scheduled.length, dutySchedule.enabled ? dutyDays.size - skippedDays : 0)
        const cabinetChanges = changes.filter(row => row.field === 'cabinet')
        const shortage = cabinetChanges.filter(row => row.value === '告急')
        const outOfStock = cabinetChanges.filter(row => row.value === '无库存')
        const ordered = cabinetChanges.filter(row => row.value === '已下单')
        const refilled = cabinetChanges.filter(row => ['告急', '无库存', '已下单'].includes(row.previous) && row.value === '充足')
        const inspectionSummary = scheduledDays ? `完成巡检 ${completed}/${scheduledDays} 天。` : '上周没有安排巡检。'
        const lines = [
          ...nextWeekLines, `【螺丝柜周报 · ${previousMonday} 至 ${addDays(currentMonday, -1)}】`,
          `${inspectionSummary}柜内告急 ${shortage.length} 次、无库存 ${outOfStock.length} 次、补充 ${refilled.length} 次、下单 ${ordered.length} 次。`,
          ...(changes.length === 0 ? ['上周没有状态变更。'] : changes.slice(0, weeklyReport.maxChangeEntries).map(row => {
            const item = row.field === 'drawer' ? `${row.part_id}·抽屉` : `${row.part.drawerId} ${row.part.kind} ${row.part.spec}`
            return `${item} · ${row.fieldName} ${row.previous || '未填写'} → ${row.value || '未填写'}`
          })),
          ...(changes.length > weeklyReport.maxChangeEntries ? ['详细变更可在小程序「变更日志 → 上周」查看。'] : []),
          link
        ]
        const message = lines.join('\n')
        if (outdatedWeekly) updatePendingMessage.run(message, weeklyJob)
        else queue.run(weeklyJob, date, randomUUID(), chatId, 'chat_id', message)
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
    db, member, members, updateRole, migrateMemberRoles, recordFeishuLogin,
    savedFeishuProfiles, feishuSyncIds, hasSavedAvatar, memberAvatar, syncFeishuMembers,
    addFeedback, listFeedback,
    drawers, update, updateDrawer, events, schedule, changeDuty, dutyOpenId, dutyAvatar, dutyDaysBetween, dutyDayDetails, updateInspection, queueNotifications, readyJobs, sent, retry
  }
}

export function readText(value, limit, label) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.length > limit) throw problem(400, `${label}最多可填 ${limit} 个字符`)
  return value.trim()
}

