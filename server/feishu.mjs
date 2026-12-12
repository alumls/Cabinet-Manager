const api = 'https://open.feishu.cn/open-apis'

export function appLink(appId) {
  const link = new URL('https://applink.feishu.cn/client/mini_program/open')
  link.searchParams.set('appId', appId)
  link.searchParams.set('path', 'pages/cabinet/index')
  return link.href
}

export function feishuClient(appId, appSecret, http = fetch) {
  const tokens = new Map()
  async function request(path, body, token) {
    const headers = { 'Content-Type': 'application/json' }
    if (token) headers.Authorization = 'Bearer ' + token
    const response = await http(api + path, {
      method: 'POST', headers, body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000)
    })
    const result = await response.json()
    if (!response.ok || result.code !== 0) {
      throw new Error(`飞书接口 ${path} 错误 ${result.code ?? response.status}`)
    }
    return result
  }

  async function token(kind) {
    const cached = tokens.get(kind)
    if (cached?.expires > Date.now()) return cached.value
    const result = await request(`/auth/v3/${kind}_access_token/internal`, {
      app_id: appId, app_secret: appSecret
    })
    const value = result[kind + '_access_token']
    if (!value) throw new Error('飞书未返回应用凭证')
    tokens.set(kind, { value, expires: Date.now() + (result.expire - 60) * 1000 })
    return value
  }

  return {
    async identify(code) {
      const { data } = await request('/mina/v2/tokenLoginValidate', { code }, await token('app'))
      if (!data?.open_id) throw new Error('飞书未返回用户 Open ID')
      return data.open_id
    },
    async send(job) {
      const { data } = await request('/im/v1/messages?receive_id_type=' + job.kind, {
        receive_id: job.recipient, msg_type: 'text',
        content: JSON.stringify({ text: job.message }), uuid: job.uuid
      }, await token('tenant'))
      if (!data?.message_id) throw new Error('飞书未返回消息 ID')
      return data.message_id
    }
  }
}

