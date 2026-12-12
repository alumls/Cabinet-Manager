import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openStore } from '../server/store.mjs'
import { localClock, boundary } from '../server/calendar.mjs'
import { feishuClient } from '../server/feishu.mjs'
import { webAuth } from '../server/web-auth.mjs'
import { callbackPath, publicOrigin } from '../server/public-url.mjs'
import { createHash } from 'node:crypto'

const roster = [
  { name: '林同学', openId: 'ou_lin' },
  { name: '陈同学', openId: 'ou_chen' },
  { name: '许同学', openId: 'ou_xu' }
]

test('抽屉坐标、独立规格状态、日志和并发编辑', () => {
  const store = openStore(':memory:', roster)
  try {
    const drawers = store.drawers()
    assert.equal(drawers.length, 75)
    assert.equal(drawers.find(drawer => drawer.id === 'C15').parts.length, 0)
    assert.equal(drawers.flatMap(drawer => drawer.parts).length, 302)
    const first = drawers[0].parts.find(part => part.spec === 'M2')
    const other = drawers[0].parts.find(part => part.spec === 'M2.5')
    const status = { cabinet: '告急', reserve: '充足', location: '2 号箱', note: '需要补充', version: 0 }
    const now = new Date('2026-12-13T15:00:00Z')
    assert.equal(store.update(first.id, status, roster[0], now).version, 1)
    assert.throws(() => store.update(first.id, status, roster[1], now), { status: 409 })
    assert.equal(store.drawers()[0].parts.find(part => part.id === other.id).cabinet, '待盘点')
    assert.deepEqual(store.events().map(row => row.field), ['location', 'reserve', 'cabinet'])
    assert.equal(store.events().at(-1).part.drawerId, 'A1')
    assert.equal(store.events().at(-1).actor, '林同学')
    assert.equal(store.events().at(-1).note, '需要补充')
  } finally { store.db.close() }
})

test('北京周一生成下周七天排班和上周周报，日私信只发给当值人', () => {
  const store = openStore(':memory:', roster)
  const options = { dailyTime: '09:00', weeklyTime: '09:00', chatId: 'oc_group', link: 'https://applink.feishu.cn' }
  try {
    const sunday = new Date('2026-12-13T15:59:59Z')
    const weekStart = new Date('2026-12-13T16:00:00Z')
    assert.deepEqual(localClock(sunday), { date: '2026-12-13', time: '23:59' })
    assert.deepEqual(localClock(weekStart), { date: '2026-12-14', time: '00:00' })
    store.schedule('2026-12-07', roster[0])
    assert.throws(() => store.complete('2026-12-07', {}, roster[1], sunday), { status: 403 })
    store.complete('2026-12-07', { note: '检查完成' }, roster[0], new Date('2026-12-07T02:00:00Z'))
    const part = store.drawers()[0].parts[0]
    store.update(part.id, { cabinet: '告急', reserve: '待盘点', version: 0 }, roster[1], sunday)
    store.update(part.id, { cabinet: '充足', reserve: '充足', version: 1 }, roster[0], weekStart)
    assert.equal(store.events({ start: boundary('2026-12-07'), end: boundary('2026-12-14') }).length, 1)
    store.queueNotifications('2026-12-14', '08:59', options)
    assert.equal(store.readyJobs('2026-12-14', Number.MAX_SAFE_INTEGER).length, 0)
    store.queueNotifications('2026-12-14', '09:00', options)
    store.queueNotifications('2026-12-14', '09:01', options)
    const now = Date.parse('2026-12-14T01:01:00Z')
    const [daily, weekly] = store.readyJobs('2026-12-14', now)
    assert.equal(daily.recipient, 'ou_chen')
    assert.equal(daily.kind, 'open_id')
    assert.equal(weekly.recipient, 'oc_group')
    assert.match(weekly.message, /2026-12-21/)
    assert.match(weekly.message, /2026-12-27/)
    assert.match(weekly.message, /完成巡检 1\/7 天。柜内告急 1 次、补充 0 次/)
    assert.match(weekly.message, /A1 螺母 M2/)
    store.sent(weekly.job, 'om_mock')
    store.retry(daily, now)
    assert.deepEqual(store.readyJobs('2026-12-14', now), [])
    const [retry] = store.readyJobs('2026-12-14', now + 60_000)
    assert.equal(retry.uuid, daily.uuid)
    assert.equal(store.readyJobs('2026-12-15', now + 86_400_000).length, 0)
  } finally { store.db.close() }
})

test('飞书网页登录和机器人消息使用各自的凭证', async () => {
  const paths = []
  const mock = async (url, options) => {
    const path = new URL(url).pathname + new URL(url).search
    paths.push(path)
    if (path === '/open-apis/authen/v2/oauth/token') {
      assert.equal(new URL(url).origin, 'https://open.feishu.cn')
      assert.equal(options.headers['Content-Type'], 'application/json')
      assert.deepEqual(JSON.parse(options.body), {
        grant_type: 'authorization_code', client_id: 'cli_mock', client_secret: 'secret',
        code: 'mock-code', code_verifier: 'mock-verifier',
        redirect_uri: 'https://cabinet.example.test:12345' + callbackPath
      })
      return Response.json({ code: 0, access_token: 'user-token' })
    }
    if (path === '/open-apis/authen/v1/user_info') {
      assert.equal(options.method, 'GET')
      assert.equal(options.headers.Authorization, 'Bearer user-token')
      return Response.json({ code: 0, data: { open_id: 'ou_user' } })
    }
    const payload = JSON.parse(options.body)
    if (path.includes('tenant_access_token')) return Response.json({ code: 0, tenant_access_token: 'tenant-token', expire: 7200 })
    assert.equal(options.headers.Authorization, 'Bearer tenant-token')
    assert.equal(path, '/open-apis/im/v1/messages?receive_id_type=chat_id')
    assert.equal(payload.receive_id, 'oc_group')
    assert.equal(payload.uuid, 'sample-id')
    assert.equal(JSON.parse(payload.content).text, '周报')
    return Response.json({ code: 0, data: { message_id: 'om_mock' } })
  }
  const feishu = feishuClient('cli_mock', 'secret', mock)
  const redirectUri = 'https://cabinet.example.test:12345' + callbackPath
  const authorize = new URL(feishu.authorize({ redirectUri, state: 'abc', challenge: 'pkce' }))
  assert.equal(authorize.origin, 'https://accounts.feishu.cn')
  assert.equal(authorize.searchParams.get('redirect_uri'), redirectUri)
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(await feishu.identify({ code: 'mock-code', verifier: 'mock-verifier', redirectUri }), 'ou_user')
  assert.equal(await feishu.send({ kind: 'chat_id', recipient: 'oc_group', message: '周报', uuid: 'sample-id' }), 'om_mock')
  assert.equal(paths.length, 4)
})

function captureResponse() {
  return {
    headers: {}, status: 0,
    setHeader(name, value) { this.headers[name] = value },
    writeHead(status, headers) {
      this.status = status
      Object.assign(this.headers, headers)
      return this
    },
    end(body) { this.body = body }
  }
}

test('网页授权校验发起浏览器，单次回调，并按机械组名单授予访问', async () => {
  const origin = publicOrigin('https://cabinet.example.test:12345/')
  assert.equal(origin, 'https://cabinet.example.test:12345')
  for (const url of ['http://cabinet.example.test', 'https://cabinet.example.test/path', 'https://127.0.0.1:8791']) {
    assert.throws(() => publicOrigin(url), /PUBLIC_BASE_URL/)
  }
  const people = new Map([[roster[0].openId, roster[0]]])
  const attempts = []
  let params
  const auth = webAuth({
    origin, roster: people,
    authorize(input) {
      params = input
      return 'https://accounts.feishu.cn/authorize'
    },
    async identify(input) {
      attempts.push(input)
      return input.code === 'known' ? roster[0].openId : 'ou_new'
    }
  })
  for (const code of ['known', 'new']) {
    const res = captureResponse()
    auth.begin({ headers: {} }, res)
    assert.equal(res.status, 303)
    assert.match(res.headers['Set-Cookie'], /HttpOnly; Secure; SameSite=Lax/)
    assert.equal(params.redirectUri, origin + callbackPath)
    const request = { headers: { cookie: res.headers['Set-Cookie'].split(';')[0] } }
    const query = new URLSearchParams({ code, state: params.state })
    const forged = captureResponse()
    await auth.finish({ headers: {} }, forged, query)
    assert.equal(forged.status, 400)
    const count = attempts.length
    const callback = captureResponse()
    await auth.finish(request, callback, query)
    assert.equal(callback.status, 303)
    assert.equal(callback.headers.Location, '/')
    assert.equal(attempts.length, count + 1)
    assert.equal(createHash('sha256').update(attempts.at(-1).verifier).digest('base64url'), params.challenge)
    const session = { headers: { cookie: callback.headers['Set-Cookie'][1].split(';')[0] } }
    assert.equal(auth.signedIn(session).person, code === 'known' ? roster[0] : undefined)
    const replay = captureResponse()
    await auth.finish(request, replay, query)
    assert.equal(replay.status, 400)
    assert.equal(attempts.length, count + 1)
    auth.logout(session, captureResponse())
    assert.equal(auth.signedIn(session), null)
  }
})

