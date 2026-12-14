const china = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
})

export function localClock(now) {
  const [date, time] = china.format(now).split(' ')
  return { date, time }
}

export function addDays(date, count) {
  const day = new Date(date + 'T00:00:00Z')
  day.setUTCDate(day.getUTCDate() + count)
  return day.toISOString().slice(0, 10)
}

export function weekday(date) {
  return new Date(date + 'T00:00:00Z').getUTCDay() || 7
}

export function monday(date) {
  return addDays(date, 1 - weekday(date))
}

export function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function boundary(date) {
  return new Date(date + 'T00:00:00+08:00').toISOString()
}

export function inspectionDeadline(day) {
  return new Date(addDays(day, 1) + 'T04:00:00+08:00').toISOString()
}

