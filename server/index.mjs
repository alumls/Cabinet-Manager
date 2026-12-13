import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { avatarSources, feishuClient } from './feishu.mjs'
import { boundary, localClock, monday, addDays } from './calendar.mjs'
import { openStore, cabinetStates, reserveStates, roleLabels, editableRoles, problem, readText } from './store.mjs'
import { publicOrigin, callbackPath } from './public-url.mjs'
import { fromCookie, webAuth, loginPage, demoLoginPage, redirect } from './web-auth.mjs'

const demo = process.argv.includes('--demo')
const host = demo ? '127.0.0.1' : process.env.HOST || '127.0.0.1'
const port = demo ? 8791 : 8793
const mode = demo ? 'demo' : 'production'
const demoCookie = 'cabinet_demo_account'
const demoSignedOut = 'signed-out'
const rosterFile = process.env.ROSTER_FILE || 'roster.json'
const appId = process.env.FEISHU_APP_ID
const appSecret = process.env.FEISHU_APP_SECRET
const enabled = !demo && process.env.ENABLE_NOTIFICATIONS === '1'
const origin = demo ? '' : publicOrigin(process.env.PUBLIC_BASE_URL)
const options = {
  dailyTime: process.env.DAILY_TIME || '09:00',
  weeklyTime: process.env.WEEKLY_TIME || '09:00',
  chatId: process.env.FEISHU_CHAT_ID,
  link: origin + '/'
}

function loadRoster() {
  if (demo) return [
    { name: '林晓', openId: 'demo_0', role: 'admin' },
    { name: '陈宇', openId: 'demo_1', role: 'maintenance' },
    { name: '许然', openId: 'demo_2', role: 'write' },
    { name: '周禾', openId: 'demo_3', role: 'read' }
  ]
  const source = existsSync(rosterFile) ? readFileSync(rosterFile, 'utf8').replace(/^\uFEFF/, '') : '[]'
  const list = JSON.parse(source)
  if (!Array.isArray(list)) throw new Error('值日名单必须是 JSON 数组')
  const ids = new Set()
  return list.map(person => {
    const name = readText(person?.name, 40, '姓名')
    const openId = person?.openId
    if (!name || typeof openId !== 'string' || !/^ou_[a-zA-Z0-9_-]+$/.test(openId) || ids.has(openId)) {
      throw new Error('值日名单有无效姓名、Open ID 或重复成员')
    }
    const role = person.role ?? 'write'
    if (typeof role !== 'string' || !Object.hasOwn(roleLabels, role)) throw new Error(`成员「${name}」的权限无效`)
    ids.add(openId)
    return { name, openId, role }
  })
}

const roster = loadRoster()
if (!demo && (!/^cli_[a-zA-Z0-9]+$/.test(appId) || !appSecret)) {
  throw new Error('请设置 FEISHU_APP_ID 与 FEISHU_APP_SECRET，或运行 npm run demo')
}
if (enabled && (!/^oc_[a-zA-Z0-9_-]+$/.test(options.chatId) || roster.length === 0)) {
  throw new Error('启用通知前请配置机械组群聊 ID 和值日名单')
}
if (!demo && [options.dailyTime, options.weeklyTime].some(time => !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
  throw new Error('通知时间必须使用 HH:MM 格式')
}

const databaseFile = demo ? 'runtime/demo.sqlite' : process.env.DATABASE_FILE || 'runtime/cabinet.sqlite'
let store
let syncingMembers = false
const feishu = feishuClient(appId, appSecret)
const auth = webAuth({
  origin, identify: feishu.identify, authorize: feishu.authorize,
  onSignIn: profile => store.recordFeishuLogin(profile.openId)
})
const webFiles = new Map([
  ['/', ['text/html', './web/index.html']],
  ['/user', ['text/html', './web/index.html']],
  ['/cabinet-view.js', ['text/javascript', './web/view.js']],
  ['/ui.js', ['text/javascript', './web/cabinet.js']],
  ['/ui.css', ['text/css', './web/cabinet.css']],
  ['/ui.ttml', ['text/plain', './web/cabinet.ttml']],
  ['/assets/LXGW975HeiSC-200W.woff2', ['font/woff2', './web/fonts/LXGW975HeiSC-200W.woff2']],
  ['/assets/LXGW975HeiSC-400W.woff2', ['font/woff2', './web/fonts/LXGW975HeiSC-400W.woff2']],
  ['/assets/LXGW975HeiSC-500W.woff2', ['font/woff2', './web/fonts/LXGW975HeiSC-500W.woff2']],
  ['/assets/LXGW975HeiSC-200W-extended.woff2', ['font/woff2', './web/fonts/LXGW975HeiSC-200W-extended.woff2']],
  ['/assets/LXGW975HeiSC-400W-extended.woff2', ['font/woff2', './web/fonts/LXGW975HeiSC-400W-extended.woff2']],
  ['/assets/LXGW975HeiSC-500W-extended.woff2', ['font/woff2', './web/fonts/LXGW975HeiSC-500W-extended.woff2']]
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
  return store.member(openId) ?? store.member(roster[0].openId)
}

function setDemoAccount(res, openId) {
  res.setHeader('Set-Cookie', `${demoCookie}=${openId}; Path=/; HttpOnly; SameSite=Strict`)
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
  return { ...person, avatarUrl: person.avatarUrl || session.avatarUrl }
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
      name: actor.name, roleLabel: roleLabels[actor.role], avatarUrl: actor.avatarUrl || '',
      canWrite: canWrite(actor.role), canManage: editableRoles(actor.role).length > 0,
      canSyncFeishu: actor.role === 'admin'
    },
    demoAccounts: demo ? store.members().map(person => ({
      openId: person.openId, label: `${person.name} · ${roleLabels[person.role]}`,
      current: person.openId === actor.openId
    })) : []
  }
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
      await Promise.all(profiles.slice(offset, offset + 6).map(async profile => {
        if (profile.avatarUrl && !store.hasSavedAvatar(profile.openId, profile.avatarUrl)) {
          profile.avatar = await feishu.downloadAvatar(profile.avatarUrl)
        }
      }))
    }
    if (getActor(req).role !== 'admin') throw problem(403, '只有管理员可以更新飞书信息')
    store.syncFeishuMembers(openIds, profiles)
    return { updated: profiles.length, skipped: openIds.length - profiles.length }
  } finally {
    syncingMembers = false
  }
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'same-origin')
  res.setHeader('Content-Security-Policy', `default-src 'self'; img-src 'self' ${avatarSources}; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`)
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
      if (store.member(auth.signedIn(req)?.openId)) return redirect(res, '/')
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
      setDemoAccount(res, roster[0].openId)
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
        return loginPage(res, 403, '你已完成飞书登录。请把 Open ID 发给管理员加入成员名单。', session.openId)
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
    if (route === 'GET /api/overview') {
      return json(res, 200, {
        drawers: store.drawers(), duty: store.schedule(today, actor),
        cabinetStates, reserveStates, demo, ...profileData(actor)
      })
    }
    if (route === 'GET /api/duty-avatar') {
      const openId = store.dutyOpenId(today)
      const member = store.member(openId)
      let avatarUrl = ''
      if (!demo && member) {
        const sessionAvatar = openId === actor.openId ? actor.avatarUrl : ''
        avatarUrl = member.avatarUrl || sessionAvatar || await feishu.memberAvatar(openId)
      }
      return json(res, 200, { day: today, avatarUrl })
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
        openId: actor.openId,
        allowedRoles: allowed.map(value => ({ value, label: roleLabels[value] })),
        members: allowed.length ? store.members().map(person => ({
          ...person, roleLabel: roleLabels[person.role], editable: allowed.includes(person.role)
        })) : []
      })
    }
    if (route === 'POST /api/user/role') {
      if (!editableRoles(actor.role).length) throw problem(403, '只有维护和管理员可以修改成员权限')
      const data = await body(req)
      const current = getActor(req)
      store.updateRole(current.openId, data)
      return json(res, 200, { ok: true })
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
      const cursor = url.searchParams.get('before')
      const before = cursor === null ? Number.MAX_SAFE_INTEGER : Number(cursor)
      if (!Number.isSafeInteger(before) || before < 1) throw problem(400, '日志游标无效')
      const week = monday(today)
      const lastWeek = url.searchParams.get('period') === 'last'
      const rows = store.events({
        before, start: lastWeek ? boundary(addDays(week, -7)) : '',
        end: lastWeek ? boundary(week) : 'Z'
      })
      return json(res, 200, {
        entries: rows.slice(0, 30), next: rows.length > 30 ? rows[29].id : null
      })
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
      if (data.day !== today) throw problem(409, '已进入新的一天，请刷新后再提交巡检')
      store.complete(today, data, current, now)
      return json(res, 200, { duty: store.schedule(today, current) })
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
    store.queueNotifications(date, time, options)
    for (const job of store.readyJobs(date, now.getTime())) {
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
    store = openStore(databaseFile, roster)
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

