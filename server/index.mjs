import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { feishuClient } from './feishu.mjs'
import { boundary, localClock, monday, addDays, validDay, weekday } from './calendar.mjs'
import { readConfig } from './config.mjs'
import { openStore, cabinetStates, drawerStates, roleLabels, editableRoles, problem } from './store.mjs'
import { publicOrigin, callbackPath } from './public-url.mjs'
import { fromCookie, webAuth, loginPage, demoLoginPage, redirect } from './web-auth.mjs'
import { readRoster, writeRoster, mergeRosterProfiles } from './roster.mjs'

const demo = process.argv.includes('--demo')
const host = demo ? '127.0.0.1' : process.env.HOST || '127.0.0.1'
const port = demo ? 8791 : 8793
const mode = demo ? 'demo' : 'production'
const demoCookie = 'cabinet_demo_account'
const demoSignedOut = 'signed-out'
const rosterFile = process.env.ROSTER_FILE || 'roster.json'
const appId = process.env.FEISHU_APP_ID
const appSecret = process.env.FEISHU_APP_SECRET
const config = readConfig()
const { version: packageVersion } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const { feedbackContactOpenId, githubUrl, version, favicon, icon } = config.project
const project = { githubUrl, version: version || packageVersion, hasFeedbackContact: Boolean(feedbackContactOpenId) }
const { dailyReminder, weeklyReport } = config.notifications
const enabled = !demo && config.notifications.enabled && (dailyReminder.enabled || weeklyReport.enabled)
const origin = demo ? '' : publicOrigin(process.env.PUBLIC_BASE_URL)
const notificationOptions = { ...config.notifications, link: origin + '/' }

const demoRoster = [
  { name: '林晓', openId: 'demo_0', role: 'admin' },
  { name: '陈宇', openId: 'demo_1', role: 'maintenance' },
  { name: '许然', openId: 'demo_2', role: 'write' },
  { name: '周禾', openId: 'demo_3', role: 'read' }
]
if (!demo && (!/^cli_[a-zA-Z0-9]+$/.test(appId) || !appSecret)) {
  throw new Error('请设置 FEISHU_APP_ID 与 FEISHU_APP_SECRET，或运行 npm run demo')
}
if (enabled && weeklyReport.enabled && !/^oc_[a-zA-Z0-9_-]+$/.test(notificationOptions.chatId)) {
  throw new Error('启用周报前请在 config.json 的 notifications.chatId 配置飞书群聊 ID')
}

const databaseFile = demo ? 'runtime/demo.sqlite' : process.env.DATABASE_FILE || 'runtime/cabinet.sqlite'
let store
let syncingMembers = false
let cachedFeedbackContact
let feedbackContactRefresh
let feedbackContactRefreshAt = 0
const roleStreams = new Map()
const feishu = feishuClient(appId, appSecret)
const auth = webAuth({
  origin, identify: feishu.identify, authorize: feishu.authorize,
  async onSignIn(profile) {
    const newMember = !readRoster(rosterFile).some(person => person.openId === profile.openId)
    const roleCheck = newMember ? feishu.initialRole(profile.openId, config.registration).catch(error => {
      console.warn('读取新成员所属部门失败，使用默认可读权限', error.message)
      return 'read'
    }) : 'read'
    const [initialLoginRole] = await Promise.all([roleCheck, cacheAvatar(profile)])
    mergeRosterProfiles(rosterFile, [profile], { initialLoginRole })
    store.recordFeishuLogin(profile)
  }
})
const webFiles = new Map([
  ['/', ['text/html', './web/index.html']],
  ['/user', ['text/html', './web/index.html']],
  ['/cabinet-view.js', ['text/javascript', './web/view.js']],
  ['/cabinet-template.js', ['text/javascript', './web/cabinet-template.js']],
  ['/view-runtime.js', ['text/javascript', './web/view-runtime.js']],
  ['/ui.js', ['text/javascript', './web/cabinet.js']],
  ['/ui.css', ['text/css', './web/cabinet.css']],
  ['/assets/favicon', [favicon.type, '../assets/' + favicon.path]],
  ['/assets/site-icon', [icon.type, '../assets/' + icon.path]],
  ['/assets/github_logo.svg', ['image/svg+xml', '../assets/github_logo.svg']],
  ['/assets/LXGW975HeiSC-200W.woff2', ['font/woff2', '../assets/fonts/LXGW975HeiSC-200W.woff2']],
  ['/assets/LXGW975HeiSC-400W.woff2', ['font/woff2', '../assets/fonts/LXGW975HeiSC-400W.woff2']],
  ['/assets/LXGW975HeiSC-500W.woff2', ['font/woff2', '../assets/fonts/LXGW975HeiSC-500W.woff2']],
  ['/assets/LXGW975HeiSC-200W-extended.woff2', ['font/woff2', '../assets/fonts/LXGW975HeiSC-200W-extended.woff2']],
  ['/assets/LXGW975HeiSC-400W-extended.woff2', ['font/woff2', '../assets/fonts/LXGW975HeiSC-400W-extended.woff2']],
  ['/assets/LXGW975HeiSC-500W-extended.woff2', ['font/woff2', '../assets/fonts/LXGW975HeiSC-500W-extended.woff2']]
])

async function body(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw problem(415, '请发送 JSON')
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 8192) throw problem(413, '提交内容过长')
    chunks.push(chunk)
  }
  let data
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {
    throw problem(400, 'JSON 格式无效')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw problem(400, '提交格式无效')
  return data
}

function json(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }).end(JSON.stringify(data))
}

function demoMember(req) {
  const openId = fromCookie(req, demoCookie)
  if (openId === demoSignedOut) return null
  return store.member(openId) ?? store.member(demoRoster[0].openId)
}

function setDemoAccount(res, openId) {
  res.setHeader('Set-Cookie', `${demoCookie}=${openId}; Path=/; HttpOnly; SameSite=Strict`)
}

function loadRoster() {
  if (demo) return demoRoster
  try {
    return readRoster(rosterFile)
  } catch (error) {
    console.error('读取本地成员名单失败', error.message)
    throw problem(503, '暂时无法读取 roster.json，请检查成员名单')
  }
}

function getActor(req) {
  if (demo) {
    const person = demoMember(req)
    if (!person) throw problem(401, '请重新登录')
    return person
  }
  const session = auth.signedIn(req)
  if (!session) throw problem(401, '请重新登录')
  const person = store.member(session.openId)
  if (!person) throw problem(403, '你还未加入螺丝柜成员名单')
  return person
}

async function cacheAvatar(profile) {
  if (profile.avatarUrl && !store.hasSavedAvatar(profile.openId, profile.avatarUrl)) {
    profile.avatar = await feishu.downloadAvatar(profile.avatarUrl)
  }
}

async function refreshFeedbackContact() {
  try {
    const [profile] = await feishu.memberProfiles([feedbackContactOpenId])
    if (!profile) throw new Error('飞书未返回该联系人')
    const avatar = await feishu.downloadAvatar(profile.avatarUrl)
    cachedFeedbackContact = { name: profile.name, avatar: avatar ?? cachedFeedbackContact?.avatar }
    feedbackContactRefreshAt = Date.now() + 60 * 60 * 1000
  } catch (error) {
    feedbackContactRefreshAt = Date.now() + 60 * 1000
    console.warn('读取飞书反馈联系人失败', error.message)
  }
}

async function feedbackContact() {
  if (demo) return { name: demoRoster[0].name }
  if (Date.now() >= feedbackContactRefreshAt) {
    feedbackContactRefresh ??= refreshFeedbackContact().finally(() => { feedbackContactRefresh = undefined })
    await feedbackContactRefresh
  }
  if (cachedFeedbackContact?.avatar) return cachedFeedbackContact
  const member = store.member(feedbackContactOpenId)
  return {
    name: cachedFeedbackContact?.name || member?.name || '反馈联系人',
    avatar: member?.avatarUrl ? store.memberAvatar(feedbackContactOpenId) : undefined
  }
}

function canWrite(role) {
  return role === 'write' || editableRoles(role).length > 0
}

function requireWrite(actor) {
  if (!canWrite(actor.role)) throw problem(403, '当前权限为可读，无法提交修改')
}

function profileData(actor) {
  return {
    profile: {
      name: actor.name, role: actor.role, roleLabel: roleLabels[actor.role], avatarUrl: actor.avatarUrl || '',
      canWrite: canWrite(actor.role), canManage: editableRoles(actor.role).length > 0,
      canSyncFeishu: actor.role === 'admin'
    },
    demoAccounts: demo ? store.members().map(person => ({
      openId: person.openId, label: `${person.name} · ${roleLabels[person.role]}`,
      current: person.openId === actor.openId
    })) : []
  }
}

function streamRole(req, res, actor) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' })
  let lastRole
  const send = () => {
    if (res.writableEnded || res.destroyed) return
    let current
    try {
      current = getActor(req)
    } catch (error) {
      if (error.status === 503) return res.write(': keep-alive\n\n')
      return res.end('event: access-revoked\ndata: {}\n\n')
    }
    if (current.role === lastRole) return res.write(': keep-alive\n\n')
    lastRole = current.role
    res.write(`data: ${lastRole}\n\n`)
  }
  const streams = roleStreams.get(actor.openId) || new Set()
  roleStreams.set(actor.openId, streams)
  streams.add(send)
  send()
  const heartbeat = setInterval(send, 5000)
  heartbeat.unref()
  res.once('close', () => {
    clearInterval(heartbeat)
    streams.delete(send)
    if (!streams.size) roleStreams.delete(actor.openId)
  })
}

async function syncMembers(req, actor) {
  if (actor.role !== 'admin') throw problem(403, '只有管理员可以更新飞书信息')
  if (demo) return { demo: true }
  if (syncingMembers) throw problem(409, '飞书成员正在同步，请稍后再试')
  syncingMembers = true
  try {
    const openIds = store.feishuSyncIds()
    const profiles = await feishu.memberProfiles(openIds).catch(error => {
      const message = `飞书成员同步失败。${error.message}`
      if (error.code !== 99991672) throw problem(502, message)
      const scopes = error.requiredScopes.join('、') || 'contact:contact.base:readonly'
      throw problem(502, `${message}。请在飞书开发者后台为应用开通应用身份权限 ${scopes}，发布新版本后重试。`)
    })
    for (let offset = 0; offset < profiles.length; offset += 6) {
      await Promise.all(profiles.slice(offset, offset + 6).map(cacheAvatar))
    }
    if (getActor(req).role !== 'admin') throw problem(403, '只有管理员可以更新飞书信息')
    mergeRosterProfiles(rosterFile, profiles)
    store.syncFeishuMembers(openIds, profiles)
    return { updated: profiles.length, skipped: openIds.length - profiles.length }
  } finally {
    syncingMembers = false
  }
}

function historyCursor(params) {
  const cursor = params.get('before')
  if (cursor === null) return undefined
  const before = Number(cursor)
  if (!Number.isSafeInteger(before) || before < 1) throw problem(400, '日志游标无效')
  return before
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'same-origin')
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  if (!demo) res.setHeader('Strict-Transport-Security', 'max-age=86400')
  try {
    const now = new Date()
    const { date: today } = localClock(now)
    const url = new URL(req.url, 'http://localhost')
    const route = req.method + ' ' + url.pathname
    if (route === 'GET /health') {
      res.setHeader('X-Screw-Cabinet-Mode', mode)
      return json(res, 200, { ok: true })
    }
    if (!demo && req.method === 'POST' && req.headers.origin !== origin) {
      throw problem(403, '请从正式网页地址提交')
    }
    if (!demo && route === 'GET /auth/feishu') {
      const session = auth.signedIn(req)
      if (session && store.member(session.openId)) return redirect(res, '/')
      return auth.begin(req, res)
    }
    if (!demo && route === 'GET ' + callbackPath) {
      return await auth.finish(req, res, url.searchParams)
    }
    if (route === 'POST /auth/logout') {
      if (!demo) return auth.logout(req, res)
      setDemoAccount(res, demoSignedOut)
      return redirect(res, '/')
    }
    if (demo && route === 'POST /auth/demo') {
      setDemoAccount(res, demoRoster[0].openId)
      return redirect(res, '/')
    }
    if (demo && (route === 'GET /' || route === 'GET /user') && !demoMember(req)) {
      return url.pathname === '/' ? demoLoginPage(res) : redirect(res, '/')
    }
    if (!demo && (route === 'GET /' || route === 'GET /user')) {
      const session = auth.signedIn(req)
      if (!session) return url.pathname === '/' ? loginPage(res) : redirect(res, '/')
      if (!store.member(session.openId)) {
        if (url.pathname === '/user') return redirect(res, '/')
        return loginPage(res, 403, '你已完成飞书登录。请联系管理员核对柜面访问权限。', session.openId)
      }
    }
    if (req.method === 'GET' && webFiles.has(url.pathname)) {
      const [type, filename] = webFiles.get(url.pathname)
      const payload = readFileSync(new URL(filename, import.meta.url))
      return res.writeHead(200, {
        'Content-Type': type.startsWith('text/') ? type + '; charset=utf-8' : type,
        'Cache-Control': type.startsWith('font/') ? 'public, max-age=86400' : 'no-store',
        'X-Content-Type-Options': 'nosniff'
      }).end(payload)
    }

    if (!url.pathname.startsWith('/api/')) throw problem(404, '页面不存在')
    const actor = getActor(req)
    const lastDutyDay = addDays(monday(today), 13)
    if (route === 'GET /api/overview') {
      return json(res, 200, {
        drawers: store.drawers(), duty: store.schedule(today, actor, now),
        cabinetStates, drawerStates, demo, ...profileData(actor)
      })
    }
    if (route === 'GET /api/duty-avatar') {
      const openId = store.dutyOpenId(today)
      const avatarUrl = store.member(openId)?.avatarUrl || ''
      return json(res, 200, { day: today, avatarUrl })
    }
    if (route === 'GET /api/duty/avatar') {
      const day = url.searchParams.get('day')
      if (!validDay(day) || day > lastDutyDay) throw problem(404, '头像不存在')
      const avatar = store.dutyAvatar(day, today)
      if (!avatar) throw problem(404, '头像不存在')
      return res.writeHead(200, { 'Content-Type': avatar.type }).end(avatar.data)
    }
    if (route === 'GET /api/duty/history') {
      const month = url.searchParams.get('month') ?? today.slice(0, 7)
      const start = month + '-01'
      if (!validDay(start) || start > lastDutyDay) throw problem(400, '请选择排班范围内的月份')
      const nextMonth = new Date(start + 'T00:00:00Z')
      nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1)
      const monthEnd = nextMonth.toISOString().slice(0, 10)
      const firstVisible = monday(start)
      const visibleEnd = addDays(monday(addDays(monthEnd, -1)), 7)
      const scheduleEnd = addDays(lastDutyDay, 1)
      const end = visibleEnd < scheduleEnd ? visibleEnd : scheduleEnd
      return json(res, 200, { today, lastDay: lastDutyDay, now: now.toISOString(), days: store.dutyDaysBetween(firstVisible, end, today) })
    }
    if (route === 'GET /api/duty/history/day') {
      const day = url.searchParams.get('day')
      if (!validDay(day) || day > lastDutyDay) throw problem(400, '请选择排班范围内的日期')
      return json(res, 200, { today, now: now.toISOString(), ...store.dutyDayDetails(day, historyCursor(url.searchParams), today) })
    }
    if (route === 'POST /api/duty/assignment') {
      if (!editableRoles(actor.role).length) throw problem(403, '只有维护和管理员可以编辑排班')
      const data = await body(req)
      const current = getActor(req)
      if (!editableRoles(current.role).length) throw problem(403, '只有维护和管理员可以编辑排班')
      const changeTime = new Date()
      const { date } = localClock(changeTime)
      store.changeDuty(date, data)
      return json(res, 200, { duty: store.schedule(date, current, changeTime) })
    }
    if (route === 'GET /api/member-avatar') {
      const openId = url.searchParams.get('openId')
      if (!openId || (openId !== actor.openId && !editableRoles(actor.role).length && openId !== store.dutyOpenId(today))) {
        throw problem(404, '头像不存在')
      }
      const avatar = store.memberAvatar(openId)
      if (!avatar) throw problem(404, '头像不存在')
      return res.writeHead(200, { 'Content-Type': avatar.type }).end(avatar.data)
    }
    if (route === 'GET /api/user') {
      const allowed = editableRoles(actor.role)
      return json(res, 200, {
        ...profileData(actor),
        project,
        openId: actor.openId,
        allowedRoles: allowed.map(value => ({ value, label: roleLabels[value] })),
        members: allowed.length ? store.members().map(person => ({
          ...person, roleLabel: roleLabels[person.role], editable: allowed.includes(person.role)
        })) : []
      })
    }
    if (route === 'GET /api/user/feedback-contact') {
      if (!feedbackContactOpenId) return json(res, 200, { contact: null })
      const { name, avatar } = await feedbackContact()
      return json(res, 200, { contact: { name, avatarUrl: avatar ? '/api/user/feedback-contact/avatar' : '' } })
    }
    if (route === 'GET /api/user/feedback-contact/avatar') {
      if (!feedbackContactOpenId) throw problem(404, '头像不存在')
      const { avatar } = await feedbackContact()
      if (!avatar) throw problem(404, '头像不存在')
      return res.writeHead(200, { 'Content-Type': avatar.type }).end(avatar.data)
    }
    if (route === 'GET /api/user/role-events') return streamRole(req, res, actor)
    if (route === 'POST /api/user/role') {
      if (!editableRoles(actor.role).length) throw problem(403, '只有维护和管理员可以修改成员权限')
      const data = await body(req)
      const current = getActor(req)
      const role = store.updateRole(current.openId, data)
      for (const send of roleStreams.get(data.openId) || []) send()
      return json(res, 200, { ok: true, role, roleLabel: roleLabels[role] })
    }
    if (route === 'POST /api/user/sync-feishu') {
      return json(res, 200, await syncMembers(req, actor))
    }
    if (demo && route === 'POST /api/demo/account') {
      const { openId } = await body(req)
      if (!store.member(openId)) throw problem(400, '找不到演示成员')
      setDemoAccount(res, openId)
      return json(res, 200, { ok: true })
    }
    if (route === 'GET /api/history') {
      const before = historyCursor(url.searchParams)
      const week = monday(today)
      const lastWeek = url.searchParams.get('period') === 'last'
      const rows = store.events({
        before, start: lastWeek ? boundary(addDays(week, -7)) : '',
        end: lastWeek ? boundary(week) : 'Z'
      })
      return json(res, 200, {
        entries: rows.slice(0, 30), next: rows.length > 30 ? rows[29].id : null,
        recent: lastWeek && before === undefined ? store.events({ limit: 5 }) : undefined
      })
    }
    if (route === 'POST /api/drawer') {
      requireWrite(actor)
      const data = await body(req)
      const current = getActor(req)
      requireWrite(current)
      return json(res, 200, store.updateDrawer(data, current, new Date()))
    }
    if (route === 'POST /api/part') {
      requireWrite(actor)
      const data = await body(req)
      const current = getActor(req)
      requireWrite(current)
      return json(res, 200, store.update(data.id, data, current, now))
    }
    if (route === 'POST /api/inspection') {
      requireWrite(actor)
      const data = await body(req)
      const current = getActor(req)
      requireWrite(current)
      const submittedAt = new Date()
      store.updateInspection(data, current, submittedAt)
      return json(res, 200, { duty: store.schedule(localClock(submittedAt).date, current, submittedAt) })
    }
    throw problem(404, '页面不存在')
  } catch (error) {
    if (!error.status) console.error(error)
    if (!res.headersSent && !res.destroyed) {
      const status = error.status || 500
      json(res, status, { status, error: error.status ? error.message : '服务暂不可用，请重试' })
    }
  }
})

let sending = false
async function notify() {
  if (sending) return
  sending = true
  try {
    const now = new Date()
    const { date, time } = localClock(now)
    store.queueNotifications(date, time, notificationOptions)
    for (const job of store.readyJobs(date, now.getTime())) {
      const active = job.kind === 'open_id'
        ? dailyReminder.enabled && time >= dailyReminder.time
        : weeklyReport.enabled && job.recipient === notificationOptions.chatId && weekday(date) === weeklyReport.weekday && time >= weeklyReport.time
      if (!active) continue
      try {
        store.sent(job.job, await feishu.send(job))
        console.log('飞书通知已发送', job.job)
      } catch (error) {
        store.retry(job, Date.now())
        console.error('飞书通知将在当天重试', job.job, error.message)
      }
    }
  } catch (error) {
    console.error('通知任务失败', error)
  } finally {
    sending = false
  }
}

server.once('error', async error => {
  if (error.code !== 'EADDRINUSE') {
    console.error(`螺丝柜启动失败：${error.message}`)
    process.exitCode = 1
    return
  }

  const probeHost = host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host
  const address = `http://${probeHost.includes(':') ? '[' + probeHost + ']' : probeHost}:${port}`
  const response = await fetch(address + '/health', {
    signal: AbortSignal.timeout(1500), redirect: 'error'
  }).catch(() => null)
  const sameMode = response?.ok && response.headers.get('X-Screw-Cabinet-Mode') === mode
  await response?.body?.cancel().catch(() => {})
  if (sameMode) {
    console.log(`${demo ? '本地演示' : '正式服务'}已在 ${address}/ 运行。`)
    return
  }
  console.error(`端口 ${port} 已被占用，未能启动螺丝柜。请确认占用端口的程序后再试。`)
  process.exitCode = 1
})

server.listen(port, host, () => {
  try {
    store = openStore(databaseFile, {
      readRoster: loadRoster,
      writeRoster: demo ? undefined : updated => writeRoster(rosterFile, updated)
    }, config.dutySchedule)
    if (!demo) {
      mergeRosterProfiles(rosterFile, store.savedFeishuProfiles(), { onlyMissing: true })
      store.migrateMemberRoles()
    }
  } catch (error) {
    console.error(`无法打开螺丝柜数据库：${error.message}`)
    process.exitCode = 1
    server.close()
    return
  }
  const address = server.address()
  if (demo) console.log(`预览 http://${host}:${address.port}/`)
  else {
    console.log(`服务已启动，本地地址 http://${host}:${address.port}/`)
    console.log(`飞书网页主页 ${origin}/`)
    console.log(`飞书 OAuth 回调 ${origin}${callbackPath}`)
  }
  if (enabled) {
    void notify()
    setInterval(notify, 30_000)
  }
})

