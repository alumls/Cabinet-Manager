const api = 'https://open.feishu.cn/open-apis'
const accounts = 'https://accounts.feishu.cn'
const avatarDomains = ['feishu.cn', 'feishucdn.com', 'larksuite.com', 'larksuitecdn.com', 'byteimg.com', 'pstatp.com']
export const avatarSources = avatarDomains.flatMap(host => [`https://${host}`, `https://*.${host}`]).join(' ')

function avatarUrl(value) {
  if (typeof value !== 'string') return ''
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return ''
  return avatarDomains.some(host => url.hostname === host || url.hostname.endsWith('.' + host)) ? url.href : ''
}

export class FeishuRequestError extends Error {
  constructor(stage, code, httpStatus) {
    const detail = code ? `错误码 ${code}` : `HTTP ${httpStatus}`
    super(`${stage}（${detail}）`)
    this.stage = stage
    this.code = code
  }
}

export function feishuClient(appId, appSecret, http = fetch) {
  let cachedTenant
  let cachedAvatar
  async function request(path, { body, token, stage = path } = {}) {
    const headers = {}
    if (body) headers['Content-Type'] = 'application/json'
    if (token) headers.Authorization = 'Bearer ' + token
    let response
    try {
      response = await http(api + path, {
        method: body ? 'POST' : 'GET', headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000), redirect: 'error'
      })
    } catch (cause) {
      throw new Error(`${stage}时无法连接飞书`, { cause })
    }
    const result = await response.json().catch(() => null)
    if (!response.ok || !result || result.error || result.code !== 0) {
      const code = Number.isSafeInteger(result?.code) && result.code !== 0 ? result.code : null
      throw new FeishuRequestError(stage, code, response.status)
    }
    return result
  }

  async function tenantToken() {
    if (cachedTenant?.expires > Date.now()) return cachedTenant.value
    const result = await request('/auth/v3/tenant_access_token/internal', {
      body: { app_id: appId, app_secret: appSecret }
    })
    const value = result.tenant_access_token
    if (!value) throw new Error('飞书未返回应用凭证')
    cachedTenant = { value, expires: Date.now() + (result.expire - 60) * 1000 }
    return value
  }

  async function lookupAvatar(openId) {
    const { data } = await request('/contact/v3/users/' + encodeURIComponent(openId) + '?user_id_type=open_id', {
      token: await tenantToken(), stage: '读取飞书值日头像'
    })
    const user = data?.user
    if (user?.open_id !== openId) return ''
    return avatarUrl(user.avatar?.avatar_72) || avatarUrl(user.avatar?.avatar_240)
  }

  return {
    authorize({ redirectUri, state, challenge }) {
      const url = new URL('/open-apis/authen/v1/authorize', accounts)
      url.search = new URLSearchParams({
        client_id: appId, response_type: 'code', scope: 'contact:user.base:readonly',
        redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: 'S256'
      }).toString()
      return url.href
    },
    async identify({ code, verifier, redirectUri }) {
      // v3 may reject a valid S256 verifier. Keep PKCE and use v2 until
      // the provider issue is resolved: https://github.com/larksuite/oapi-sdk-go/issues/230
      const result = await request('/authen/v2/oauth/token', {
        stage: '换取飞书登录凭证', body: {
          grant_type: 'authorization_code', client_id: appId, client_secret: appSecret,
          code, code_verifier: verifier, redirect_uri: redirectUri
        }
      })
      if (!result.access_token) throw new Error('飞书未返回用户凭证')
      const { data } = await request('/authen/v1/user_info', {
        token: result.access_token, stage: '读取飞书用户身份'
      })
      if (!data?.open_id) throw new Error('飞书未返回用户 Open ID')
      return {
        openId: data.open_id,
        avatarUrl: avatarUrl(data.avatar_thumb) || avatarUrl(data.avatar_url)
      }
    },
    memberAvatar(openId) {
      if (cachedAvatar?.openId === openId && cachedAvatar.expires > Date.now()) return cachedAvatar.result
      const entry = { openId, expires: Infinity }
      entry.result = lookupAvatar(openId).catch(error => {
        console.warn('值日头像暂不可用', error.message)
        return ''
      }).then(url => {
        entry.expires = Date.now() + (url ? 3600 : 300) * 1000
        return url
      })
      cachedAvatar = entry
      return entry.result
    },
    async send(job) {
      const { data } = await request('/im/v1/messages?receive_id_type=' + job.kind, {
        token: await tenantToken(), body: {
          receive_id: job.recipient, msg_type: 'text',
          content: JSON.stringify({ text: job.message }), uuid: job.uuid
        }
      })
      if (!data?.message_id) throw new Error('飞书未返回消息 ID')
      return data.message_id
    }
  }
}

