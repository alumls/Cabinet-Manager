const api = 'https://open.feishu.cn/open-apis'
const accounts = 'https://accounts.feishu.cn'
const avatarDomains = ['feishu.cn', 'feishucdn.com', 'larksuite.com', 'larksuitecdn.com', 'byteimg.com', 'pstatp.com']
const avatarTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'])
const maxAvatarBytes = 256 * 1024

function avatarUrl(value) {
  if (typeof value !== 'string') return ''
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return ''
  return avatarDomains.some(host => url.hostname === host || url.hostname.endsWith('.' + host)) ? url.href : ''
}

function contactAvatar(user) {
  return avatarUrl(user.avatar?.avatar_72) || avatarUrl(user.avatar?.avatar_240)
}

export class FeishuRequestError extends Error {
  constructor(stage, code, httpStatus, requiredScopes = []) {
    const detail = code ? `错误码 ${code}` : `HTTP ${httpStatus}`
    super(`${stage}（${detail}）`)
    this.stage = stage
    this.code = code
    this.requiredScopes = requiredScopes
  }
}

export function feishuClient(appId, appSecret, http = fetch) {
  let cachedTenant
  async function request(path, { body, token, stage = path, signal = AbortSignal.timeout(10_000) } = {}) {
    const headers = {}
    if (body) headers['Content-Type'] = 'application/json'
    if (token) headers.Authorization = 'Bearer ' + token
    let response
    try {
      response = await http(api + path, {
        method: body ? 'POST' : 'GET', headers,
        body: JSON.stringify(body),
        signal, redirect: 'error'
      })
    } catch (cause) {
      throw new Error(`${stage}时无法连接飞书`, { cause })
    }
    const result = await response.json().catch(() => null)
    if (!response.ok || !result || result.error || result.code !== 0) {
      const code = Number.isSafeInteger(result?.code) && result.code !== 0 ? result.code : null
      const violations = result?.error?.permission_violations
      const requiredScopes = code === 99991672 && Array.isArray(violations)
        ? [...new Set(violations.map(item => item?.subject).filter(scope =>
          typeof scope === 'string' && /^[\w.-]+(?::[\w.-]+)+$/.test(scope)))].slice(0, 8)
        : []
      if (code === 99991672 && token && cachedTenant?.value === token) cachedTenant = undefined
      throw new FeishuRequestError(stage, code, response.status, requiredScopes)
    }
    return result
  }

  async function tenantToken(signal) {
    if (cachedTenant?.expires > Date.now()) return cachedTenant.value
    const result = await request('/auth/v3/tenant_access_token/internal', {
      body: { app_id: appId, app_secret: appSecret }, signal
    })
    const value = result.tenant_access_token
    if (!value) throw new Error('飞书未返回应用凭证')
    cachedTenant = { value, expires: Date.now() + (result.expire - 60) * 1000 }
    return value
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
        name: typeof data.name === 'string' ? data.name.trim() : '',
        avatarUrl: avatarUrl(data.avatar_thumb) || avatarUrl(data.avatar_url)
      }
    },
    async initialRole(openId, { departmentRoles, defaultRole }) {
      if (!departmentRoles.length) return defaultRole
      const signal = AbortSignal.timeout(5000)
      const token = await tenantToken(signal)
      const query = '?user_id_type=open_id&department_id_type=open_department_id'
      const { data } = await request('/contact/v3/users/' + encodeURIComponent(openId) + query, {
        token, signal, stage: '读取飞书成员所属部门'
      })
      const user = data?.user
      if (user?.open_id !== openId || !Array.isArray(user.department_ids)) return 'read'
      const status = user.status
      if (status?.is_frozen || status?.is_resigned || status?.is_exited || status?.is_unjoin) return 'read'
      const ids = [...new Set(user.department_ids.filter(id => typeof id === 'string' && /^od-[a-zA-Z0-9_-]+$/.test(id)))]
      let names
      for (const rule of departmentRoles) {
        if (rule.departmentId) {
          if (ids.includes(rule.departmentId)) return rule.role
          continue
        }
        if (!names) {
          const departments = await Promise.allSettled(ids.map(id => request(
            '/contact/v3/departments/' + encodeURIComponent(id) + '?department_id_type=open_department_id',
            { token, signal, stage: '读取飞书部门名称' }
          )))
          names = departments.map((result, index) => {
            const department = result.status === 'fulfilled' ? result.value.data?.department : null
            if (department?.open_department_id !== ids[index] || department.status?.is_deleted) return []
            return [department.name, department.i18n_name?.zh_cn].filter(Boolean)
          })
        }
        if (names.some(aliases => aliases.includes(rule.departmentName))) return rule.role
        if (names.some(aliases => !aliases.length)) return 'read'
      }
      return defaultRole
    },
    async memberProfiles(openIds) {
      if (!openIds.length) return []
      const token = await tenantToken()
      const profiles = []
      for (let offset = 0; offset < openIds.length; offset += 50) {
        const batch = new Set(openIds.slice(offset, offset + 50))
        const query = new URLSearchParams({ user_id_type: 'open_id' })
        for (const openId of batch) query.append('user_ids', openId)
        const { data } = await request('/contact/v3/users/batch?' + query, { token, stage: '批量读取飞书成员信息' })
        if (!Array.isArray(data?.items)) throw new Error('飞书未返回成员列表')
        for (const user of data.items) {
          if (!batch.delete(user?.open_id)) continue
          const status = user.status
          if (status?.is_frozen || status?.is_resigned || status?.is_exited || status?.is_unjoin) continue
          if (typeof user.name !== 'string' || !user.name.trim()) throw new Error('飞书未返回成员姓名，请检查获取用户基本信息权限')
          profiles.push({ openId: user.open_id, name: user.name.trim(), avatarUrl: contactAvatar(user) })
        }
      }
      return profiles
    },
    async downloadAvatar(value) {
      const url = avatarUrl(value)
      if (!url) return null
      try {
        const response = await http(url, { signal: AbortSignal.timeout(4000), redirect: 'error' })
        const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
        if (!response.ok || !response.body || !avatarTypes.has(type) || Number(response.headers.get('content-length')) > maxAvatarBytes) {
          await response.body?.cancel()
          return null
        }
        const chunks = []
        let size = 0
        for await (const chunk of response.body) {
          size += chunk.byteLength
          if (size > maxAvatarBytes) return null
          chunks.push(chunk)
        }
        return size ? { type, data: Buffer.concat(chunks, size) } : null
      } catch {
        return null
      }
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

