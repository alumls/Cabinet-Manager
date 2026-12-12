import { createServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { appLink, feishuClient } from './feishu.mjs'
import { boundary, localClock, monday, addDays } from './calendar.mjs'
import { openStore, cabinetStates, reserveStates, problem, readText } from './store.mjs'

const demo = process.argv.includes('--demo')
const host = demo ? '127.0.0.1' : process.env.HOST || '127.0.0.1'
const port = Number(process.env.PORT || 8791)
const rosterFile = process.env.ROSTER_FILE || 'roster.json'
const appId = process.env.FEISHU_APP_ID
const appSecret = process.env.FEISHU_APP_SECRET
const enabled = !demo && process.env.ENABLE_NOTIFICATIONS === '1'
const options = {
  dailyTime: process.env.DAILY_TIME || '09:00',
  weeklyTime: process.env.WEEKLY_TIME || '09:00',
  chatId: process.env.FEISHU_CHAT_ID,
  link: appLink(appId || '')
}

function loadRoster() {
  if (demo) return ['林晓', '陈宇', '许然', '周禾'].map((name, index) => ({ name, openId: 'demo_' + index }))
  const source = existsSync(rosterFile) ? readFileSync(rosterFile, 'utf8').replace(/^\uFEFF/, '') : '[]'
  const list = JSON.parse(source)
  if (!Array.isArray(list)) throw new Error('值日名单必须是 JSON 数组')
  const ids = new Set()
  return list.map(person => {
    const name = readText(person?.name, 40, '姓名')
    const openId = person?.openId
    if (!name || !/^ou_[a-zA-Z0-9_-]+$/.test(openId) || ids.has(openId)) {
      throw new Error('值日名单有无效姓名、Open ID 或重复成员')
    }
    ids.add(openId)
    return { name, openId }
  })
}

const roster = loadRoster()
if (!demo && (!/^cli_[a-zA-Z0-9]+$/.test(appId) || !appSecret)) {
  throw new Error('请设置 FEISHU_APP_ID 与 FEISHU_APP_SECRET，或运行 npm run demo')
}
if (enabled && (!/^oc_[a-zA-Z0-9_-]+$/.test(options.chatId) || roster.length === 0)) {
  throw new Error('启用通知前请配置机械组群聊 ID 和值日名单')
}
if ([options.dailyTime, options.weeklyTime].some(time => !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
  throw new Error('通知时间必须使用 HH:MM 格式')
}

const store = openStore(demo ? 'runtime/demo.sqlite' : process.env.DATABASE_FILE || 'runtime/cabinet.sqlite', roster)
const feishu = feishuClient(appId, appSecret)
const sessions = new Map()
const rosterById = new Map(roster.map(person => [person.openId, person]))
const previewFiles = new Map([
  ['/', ['text/html', './preview.html']],
  ['/preview.js', ['text/javascript', './preview.js']],
  ['/ui.js', ['text/javascript', '../miniapp/pages/cabinet/index.js']],
  ['/ui.css', ['text/css', '../miniapp/pages/cabinet/index.ttss']],
  ['/ui.ttml', ['text/plain', '../miniapp/pages/cabinet/index.ttml']],
  ['/assets/cabinet.jpg', ['image/jpeg', '../miniapp/assets/cabinet.jpg']]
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

function key(token) {
  return createHash('sha256').update(token).digest('hex')
}

function getActor(req, today) {
  if (demo) {
    const display = store.schedule(today, roster[0]).today
    return roster.find(person => person.name === display.name) || roster[0]
  }
  const token = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1]
  const session = token && sessions.get(key(token))
  if (!session || session.expires < Date.now()) throw problem(401, '请重新登录')
  return session.person
}

const server = createServer(async (req, res) => {
  try {
    const now = new Date()
    const { date: today } = localClock(now)
    const url = new URL(req.url, 'http://localhost')
    const route = req.method + ' ' + url.pathname
    if (route === 'GET /health') return json(res, 200, { ok: true })
    if (demo && req.method === 'GET' && previewFiles.has(url.pathname)) {
      const [type, filename] = previewFiles.get(url.pathname)
      const payload = readFileSync(new URL(filename, import.meta.url))
      return res.writeHead(200, {
        'Content-Type': type.startsWith('image/') ? type : type + '; charset=utf-8',
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
      }).end(payload)
    }

    if (route === 'POST /api/login') {
      if (demo) return json(res, 200, { token: 'demo' })
      const code = readText((await body(req)).code, 256, '登录码')
      if (!code) throw problem(400, '飞书登录码为空')
      let openId
      try { openId = await feishu.identify(code) } catch (error) {
        console.error(error.message)
        throw problem(502, '飞书登录暂不可用，请重试')
      }
      const person = rosterById.get(openId)
      if (!person) return json(res, 403, {
        error: '你还未加入机械组值日名单。请把以下 Open ID 发给管理员。', openId
      })
      for (const [id, session] of sessions) {
        if (session.expires <= now.getTime()) sessions.delete(id)
      }
      const token = randomBytes(32).toString('hex')
      sessions.set(key(token), { person, expires: now.getTime() + 43_200_000 })
      return json(res, 200, { token })
    }

    if (!url.pathname.startsWith('/api/')) throw problem(404, '页面不存在')
    const actor = getActor(req, today)
    if (route === 'GET /api/overview') {
      return json(res, 200, {
        drawers: store.drawers(), duty: store.schedule(today, actor),
        cabinetStates, reserveStates, demo
      })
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
      const data = await body(req)
      return json(res, 200, store.update(data.id, data, actor, now))
    }
    if (route === 'POST /api/inspection') {
      const data = await body(req)
      if (data.day !== today) throw problem(409, '已进入新的一天，请刷新后再提交巡检')
      store.complete(today, data, actor, now)
      return json(res, 200, { duty: store.schedule(today, actor) })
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

server.listen(port, host, () => {
  const address = server.address()
  console.log(demo ? `预览 http://${host}:${address.port}/` : `服务已启动，端口 ${address.port}`)
  if (enabled) {
    void notify()
    setInterval(notify, 30_000)
  }
})

