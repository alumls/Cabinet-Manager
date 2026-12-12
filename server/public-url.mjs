import { isIP } from 'node:net'

export function publicOrigin(value) {
  let url
  try { url = new URL(value) } catch {}
  if (!url || url.protocol !== 'https:' || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash ||
      !url.hostname.includes('.') || url.hostname.endsWith('.localhost') || isIP(url.hostname)) {
    throw new Error('PUBLIC_BASE_URL 必须是可从公网访问的 HTTPS 域名，可带端口，不能带路径')
  }
  return url.origin
}

export const callbackPath = '/auth/feishu/callback'

