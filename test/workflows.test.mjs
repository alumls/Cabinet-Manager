import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openStore } from '../server/store.mjs'
import { localClock, boundary } from '../server/calendar.mjs'
import { feishuClient } from '../server/feishu.mjs'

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

test('飞书免登与消息调用使用各自的凭证和收件人类型', async () => {
  const paths = []
  const mock = async (url, options) => {
    const path = new URL(url).pathname + new URL(url).search
    paths.push(path)
    const payload = JSON.parse(options.body)
    if (path.includes('app_access_token')) return Response.json({ code: 0, app_access_token: 'app-token', expire: 7200 })
    if (path.includes('tenant_access_token')) return Response.json({ code: 0, tenant_access_token: 'tenant-token', expire: 7200 })
    if (path.includes('tokenLoginValidate')) {
      assert.equal(options.headers.Authorization, 'Bearer app-token')
      assert.equal(payload.code, 'mock-code')
      return Response.json({ code: 0, data: { open_id: 'ou_user' } })
    }
    assert.equal(options.headers.Authorization, 'Bearer tenant-token')
    assert.equal(path, '/open-apis/im/v1/messages?receive_id_type=chat_id')
    assert.equal(payload.receive_id, 'oc_group')
    assert.equal(payload.uuid, 'sample-id')
    assert.equal(JSON.parse(payload.content).text, '周报')
    return Response.json({ code: 0, data: { message_id: 'om_mock' } })
  }
  const feishu = feishuClient('cli_mock', 'secret', mock)
  assert.equal(await feishu.identify('mock-code'), 'ou_user')
  assert.equal(await feishu.send({ kind: 'chat_id', recipient: 'oc_group', message: '周报', uuid: 'sample-id' }), 'om_mock')
  assert.equal(paths.length, 4)
})

