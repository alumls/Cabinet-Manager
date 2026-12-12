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

export function monday(date) {
  const day = new Date(date + 'T00:00:00Z').getUTCDay()
  return addDays(date, -((day + 6) % 7))
}

export function boundary(date) {
  return new Date(date + 'T00:00:00+08:00').toISOString()
}

