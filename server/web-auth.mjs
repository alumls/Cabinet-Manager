import { createHash, randomBytes } from 'node:crypto'
import { callbackPath } from './public-url.mjs'
import { problem } from './store.mjs'
import { FeishuRequestError } from './feishu.mjs'

const sessionCookie = '__Host-cabinet_session'
const oauthCookie = '__Host-cabinet_oauth'
const loginSeconds = 600
const sessionSeconds = 12 * 3600

function cookie(name, value, seconds) {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`
}

export function fromCookie(req, name) {
  return (req.headers.cookie || '').split(';')
    .map(entry => entry.trim())
    .find(entry => entry.startsWith(name + '='))?.slice(name.length + 1)
}

function token() {
  return randomBytes(32).toString('base64url')
}

function expire(cache) {
  const now = Date.now()
  for (const [id, entry] of cache) {
    if (entry.expires <= now) cache.delete(id)
  }
}

export function webAuth({ origin, identify, authorize, onSignIn }) {
  const pending = new Map()
  const sessions = new Map()
  const redirectUri = origin + callbackPath

  function signedIn(req) {
    const id = fromCookie(req, sessionCookie)
    const session = sessions.get(id)
    if (!session || session.expires <= Date.now()) return null
    return session.profile
  }

  function begin(req, res) {
    expire(pending)
    pending.delete(fromCookie(req, oauthCookie))
    if (pending.size >= 1024) throw problem(429, '登录请求过多，请稍后再试')
    const state = token()
    const verifier = token()
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    pending.set(state, { verifier, expires: Date.now() + loginSeconds * 1000 })
    res.setHeader('Set-Cookie', cookie(oauthCookie, state, loginSeconds))
    return redirect(res, authorize({ redirectUri, state, challenge }))
  }

  async function finish(req, res, params) {
    res.setHeader('Set-Cookie', cookie(oauthCookie, '', 0))
    const state = params.get('state')
    const flow = pending.get(state)
    if (!flow || state !== fromCookie(req, oauthCookie) || flow.expires <= Date.now()) {
      return loginPage(res, 400, '登录链接已失效，请重新登录。')
    }
    pending.delete(state)
    if (params.has('error')) return loginPage(res, 403, '飞书授权没有完成，请重新登录。')
    const code = params.get('code')
    if (!code || code.length > 4096) return loginPage(res, 400, '飞书未返回有效授权码，请重新登录。')
    let profile
    try {
      profile = await identify({ code, verifier: flow.verifier, redirectUri })
      if (typeof profile.openId !== 'string' || !/^ou_[a-zA-Z0-9_-]+$/.test(profile.openId)) {
        throw new Error('飞书未返回有效 Open ID')
      }
      await onSignIn?.(profile)
    } catch (error) {
      console.error('飞书登录失败', error.message)
      const detail = error instanceof FeishuRequestError ? error.message + '。' : ''
      return loginPage(res, 502, `飞书登录失败。${detail}请从主页重新登录，或把错误码发给管理员。`)
    }
    expire(sessions)
    sessions.delete(fromCookie(req, sessionCookie))
    const id = token()
    sessions.set(id, { profile: { openId: profile.openId }, expires: Date.now() + sessionSeconds * 1000 })
    res.setHeader('Set-Cookie', [
      cookie(oauthCookie, '', 0),
      cookie(sessionCookie, id, sessionSeconds)
    ])
    return redirect(res, '/')
  }

  function logout(req, res) {
    pending.delete(fromCookie(req, oauthCookie))
    sessions.delete(fromCookie(req, sessionCookie))
    res.setHeader('Set-Cookie', [cookie(oauthCookie, '', 0), cookie(sessionCookie, '', 0)])
    return redirect(res, '/')
  }

  return { signedIn, begin, finish, logout }
}

export function redirect(res, location) {
  res.writeHead(303, { Location: location }).end()
}

export function loginPage(res, status = 200, message = '请使用星云EGA战队飞书账号登录。', openId) {
  // Open ID 已校验字符集；message 由本服务固定文案提供。
  const details = openId ? `<p>你的 Open ID 为 <code class="open-id">${openId}</code>。</p>` : ''
  const action = openId
    ? '<form method="post" action="/auth/logout"><button class="secondary">退出并切换账号</button></form>'
    : '<a class="primary login-button" href="/auth/feishu">使用飞书登录</a>'
  return renderLoginPage(res, status, message, action, details)
}

export function demoLoginPage(res) {
  const action = '<form method="post" action="/auth/demo"><button class="primary login-button" type="submit">进入本地演示</button></form>'
  return renderLoginPage(res, 200, '请使用示例账号进入本地演示。', action)
}

function renderLoginPage(res, status, message, action, details = '') {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>螺丝柜管理</title>
  <link rel="icon" href="/assets/favicon">
  <link rel="stylesheet" href="/ui.css">
</head>
<body>
  <main class="card login-page">
    <h1>螺丝柜管理</h1>
    <p>${message}</p>
    ${details}
    ${action}
  </main>
</body>
</html>`)
}

