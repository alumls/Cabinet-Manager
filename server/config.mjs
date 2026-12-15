import { readFileSync } from 'node:fs'
import { extname } from 'node:path'

const registrationRoles = ['read', 'write', 'maintenance']
const iconTypes = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/vnd.microsoft.icon', '.webp': 'image/webp'
}
export const allWeekdays = [1, 2, 3, 4, 5, 6, 7]

function requireValue(valid, field, expected) {
  if (!valid) throw new Error(`config.json 的 ${field} ${expected}`)
}

function section(value, field) {
  if (value === undefined) return {}
  requireValue(value && typeof value === 'object' && !Array.isArray(value), field, '必须是对象')
  return value
}

function boolean(value, fallback, field) {
  if (value === undefined) return fallback
  requireValue(typeof value === 'boolean', field, '必须是 true 或 false')
  return value
}

function string(value, field) {
  if (value === undefined) return ''
  requireValue(typeof value === 'string', field, '必须是字符串')
  return value.trim()
}

function iconAsset(value, field, fallback) {
  const file = string(value, field) || fallback
  const segments = file.split('/')
  const extension = extname(file).toLowerCase()
  requireValue(Object.hasOwn(iconTypes, extension) && segments.every(segment =>
    segment && segment !== '.' && segment !== '..' && !/[\\:\u0000-\u001f]/.test(segment)
  ), field, '必须是相对于 assets/ 的 SVG、PNG、ICO 或 WebP 路径')
  return { path: segments.map(encodeURIComponent).join('/'), type: iconTypes[extension] }
}

function role(value, field) {
  requireValue(registrationRoles.includes(value), field, '必须是 read、write 或 maintenance')
  return value
}

function time(value, envValue, field) {
  const result = value === undefined ? envValue || '09:00' : value
  requireValue(typeof result === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(result), field, '必须是 HH:MM 格式')
  return result
}

export function readConfig(filename = 'config.json', env = process.env) {
  let source = '{}'
  try {
    source = readFileSync(filename, 'utf8').replace(/^\uFEFF/, '')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  let parsed
  try { parsed = JSON.parse(source) } catch { throw new Error('config.json 不是有效的 JSON') }
  const config = section(parsed, '根配置')

  const project = section(config.project, 'project')
  const version = string(project.version, 'project.version')
  const { githubUrl: repositoryUrl = 'https://github.com/alumls/Cabinet-Manager' } = project
  const githubUrl = string(repositoryUrl, 'project.githubUrl')
  requireValue(!githubUrl || /^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+\/?$/i.test(githubUrl),
    'project.githubUrl', '必须是 GitHub 仓库的 HTTPS 地址')
  const feedbackContactOpenId = string(project.feedbackContactOpenId, 'project.feedbackContactOpenId')
  requireValue(!feedbackContactOpenId || /^ou_[a-zA-Z0-9_-]+$/.test(feedbackContactOpenId),
    'project.feedbackContactOpenId', '必须是 ou_ 开头的飞书 Open ID')
  const favicon = iconAsset(project.favicon, 'project.favicon', 'ega-nebby-icon-white.svg')
  const icon = iconAsset(project.icon, 'project.icon', 'ega-nebby-icon.svg')

  const registration = section(config.registration, 'registration')
  const rules = registration.departmentRoles === undefined
    ? [{ departmentId: env.FEISHU_MECHANICAL_DEPARTMENT_ID, role: 'write' }]
    : registration.departmentRoles
  requireValue(Array.isArray(rules), 'registration.departmentRoles', '必须是数组')
  const departmentRoles = rules.flatMap((value, index) => {
    const field = `registration.departmentRoles[${index}]`
    const rule = section(value, field)
    const departmentId = string(rule.departmentId, `${field}.departmentId`)
    if (!departmentId) return []
    requireValue(/^od-[a-zA-Z0-9_-]+$/.test(departmentId), `${field}.departmentId`, '必须是 od- 开头的 Open Department ID')
    return [{ departmentId, role: role(rule.role, `${field}.role`) }]
  })

  const dutySchedule = section(config.dutySchedule, 'dutySchedule')
  const weekdays = dutySchedule.weekdays === undefined ? allWeekdays : dutySchedule.weekdays
  requireValue(Array.isArray(weekdays) && weekdays.length && weekdays.every(day => allWeekdays.includes(day)) &&
    new Set(weekdays).size === weekdays.length, 'dutySchedule.weekdays', '必须填写不重复的 1 到 7，分别表示周一到周日')

  const notifications = section(config.notifications, 'notifications')
  const dailyReminder = section(notifications.dailyReminder, 'notifications.dailyReminder')
  const weeklyReport = section(notifications.weeklyReport, 'notifications.weeklyReport')
  const weekday = weeklyReport.weekday === undefined ? 1 : weeklyReport.weekday
  const maxChangeEntries = weeklyReport.maxChangeEntries === undefined ? 12 : weeklyReport.maxChangeEntries
  requireValue(allWeekdays.includes(weekday), 'notifications.weeklyReport.weekday', '必须是 1 到 7')
  requireValue(Number.isSafeInteger(maxChangeEntries) && maxChangeEntries >= 0,
    'notifications.weeklyReport.maxChangeEntries', '必须是非负整数')

  return {
    project: { version, githubUrl, feedbackContactOpenId, favicon, icon },
    registration: { defaultRole: role(registration.defaultRole === undefined ? 'read' : registration.defaultRole, 'registration.defaultRole'), departmentRoles },
    dutySchedule: { enabled: boolean(dutySchedule.enabled, true, 'dutySchedule.enabled'), weekdays },
    notifications: {
      enabled: boolean(notifications.enabled, env.ENABLE_NOTIFICATIONS === '1', 'notifications.enabled'),
      chatId: string(notifications.chatId, 'notifications.chatId') || env.FEISHU_CHAT_ID || '',
      dailyReminder: {
        enabled: boolean(dailyReminder.enabled, true, 'notifications.dailyReminder.enabled'),
        time: time(dailyReminder.time, env.DAILY_TIME, 'notifications.dailyReminder.time')
      },
      weeklyReport: {
        enabled: boolean(weeklyReport.enabled, true, 'notifications.weeklyReport.enabled'),
        weekday, time: time(weeklyReport.time, env.WEEKLY_TIME, 'notifications.weeklyReport.time'),
        includeNextWeekDuty: boolean(weeklyReport.includeNextWeekDuty, true, 'notifications.weeklyReport.includeNextWeekDuty'),
        maxChangeEntries
      }
    }
  }
}
