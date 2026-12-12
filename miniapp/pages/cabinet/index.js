const { apiOrigin, useWebSession } = require('../../config')

const tone = {
  '充足': 'good', '告急': 'low', '已下单': 'ordered',
  '待盘点': 'pending', '无库存': 'low'
}
const tabs = [
  { id: 'cabinet', label: '螺丝柜' },
  { id: 'duty', label: '值日排班' },
  { id: 'history', label: '变更日志' }
]
const filters = ['全部', '告急', '已下单', '充足', '待盘点']
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

function formattedTime(iso) {
  const china = new Date(new Date(iso).getTime() + 8 * 3600 * 1000).toISOString()
  return china.slice(5, 16).replace('T', ' ')
}

function normalize(query) {
  return query.trim().toLowerCase().replace(/[×＊*]/g, 'x').replace(/\s+/g, '')
}

function partView(part) {
  return Object.assign({}, part, {
    cabinetTone: tone[part.cabinet], reserveTone: tone[part.reserve]
  })
}

function includesQuery(part, drawer, query) {
  return !query || normalize(part.kind + part.spec).includes(query) ||
    normalize(part.spec.replace(/^[HC]/, '')).includes(query) ||
    normalize(drawer.id) === query
}

function statusOf(parts) {
  return ['告急', '已下单', '待盘点', '充足'].find(status => parts.some(part => part.cabinet === status))
}

function markOptions(options, selected) {
  return options.map(value => ({ value, css: 'choice ' + tone[value] + (value === selected ? ' picked' : '') }))
}

function call(name, options) {
  return new Promise((resolve, reject) => {
    tt[name](Object.assign({}, options, {
      success: resolve,
      fail: () => reject(new Error('连接失败，请检查网络后重试'))
    }))
  })
}

async function http(path, data, token) {
  const result = await call('request', {
    url: apiOrigin + path, method: data ? 'POST' : 'GET',
    data, header: { 'content-type': 'application/json', authorization: token ? 'Bearer ' + token : '' }
  })
  let response
  try {
    response = typeof result.data === 'string' ? JSON.parse(result.data) : result.data
  } catch {
    throw new Error('服务器返回了无法读取的内容，请重试')
  }
  const status = result.statusCode || response?.status
  if (!response || status < 200 || status >= 300 || response.error) {
    const error = new Error(response?.error || '请求失败，请重试')
    error.status = status
    error.openId = response?.openId
    throw error
  }
  return response
}

Page({
  data: {
    tab: 'cabinet', tabs, showCabinet: true, showDuty: false, showHistory: false,
    loading: true, ready: false, error: '', openId: '', query: '', filter: '全部',
    rows: [], searchResults: [], searching: false, metrics: [], columns: ['A', 'B', 'C', 'D', 'E'],
    filterOptions: filters.map(value => ({ value, css: 'chip' + (value === '全部' ? ' active' : '') })),
    history: [], recent: [], historyPeriod: 'all', historyError: '', historyBusy: false,
    allPeriodClass: 'chip active', lastPeriodClass: 'chip', historyEmpty: false,
    showDrawer: false, showEdit: false, showInspection: false,
    showPhoto: false, note: '', inspectionNote: '', submitError: '', saving: false
  },

  onLoad() {
    this.openTab('cabinet')
    this.refresh()
  },

  onShow() {
    if (this.data.ready && !this.data.showEdit && !this.data.showInspection) this.refresh()
  },

  async onPullDownRefresh() {
    try { await this.refresh() } finally { tt.stopPullDownRefresh() }
  },

  async authenticate() {
    if (!this.loginPending) {
      this.loginPending = (async () => {
        const { code } = await call('login')
        const session = await http('/api/login', { code })
        this.token = session.token
      })()
    }
    try { await this.loginPending } finally { this.loginPending = null }
  },

  async api(path, body) {
    if (useWebSession) {
      try { return await http(path, body) } catch (error) {
        if (error.status === 401) tt.refreshLogin()
        throw error
      }
    }
    if (!this.token) await this.authenticate()
    try {
      return await http(path, body, this.token)
    } catch (error) {
      if (error.status !== 401) throw error
      this.token = ''
      await this.authenticate()
      return http(path, body, this.token)
    }
  },

  async refresh() {
    if (this.refreshing) return this.refreshing
    this.refreshing = this.loadOverview()
    try { await this.refreshing } finally { this.refreshing = null }
  },

  async loadOverview() {
    this.setData({ error: '', openId: '', loading: !this.data.ready })
    try {
      const result = await this.api('/api/overview')
      this.drawers = result.drawers
      this.cabinetStates = result.cabinetStates
      this.reserveStates = result.reserveStates
      this.setDuty(result.duty)
      this.renderCabinet()
      if (this.data.showDrawer) this.setDrawer(this.data.drawer.id)
      this.setData({ ready: true, demo: result.demo })
      await this.loadHistory()
    } catch (error) {
      this.setData({ error: error.message, openId: error.openId || '' })
    } finally {
      this.setData({ loading: false })
    }
  },

  setDuty(duty) {
    const decorate = week => week.map((day, index) => Object.assign({}, day, {
      label: weekdays[index], shortDate: day.day.slice(5),
      rowClass: 'duty-row' + (day.today ? ' is-today' : '')
    }))
    this.setData({
      today: duty.today, canInspect: duty.today.mine && !duty.today.completed,
      currentWeek: decorate(duty.current), nextWeek: decorate(duty.next),
      todayDate: duty.today.day.slice(5).replace('-', '月') + '日'
    })
  },

  renderCabinet() {
    const { query, filter } = this.data
    const q = normalize(query)
    const searching = Boolean(q)
    const result = []
    const counts = Object.fromEntries(filters.slice(1).map(value => [value, 0]))
    const cells = this.drawers.map(drawer => {
      drawer.parts.forEach(part => { counts[part.cabinet]++ })
      const matches = drawer.parts.filter(part =>
        includesQuery(part, drawer, q) && (filter === '全部' || filter === part.cabinet))
      if (searching) matches.forEach(part =>
        result.push(Object.assign(partView(part), { drawerId: drawer.id })))
      const visibleStatus = statusOf(matches)
      const kinds = [...new Set(drawer.parts.map(part => part.kind))]
      return {
        id: drawer.id, caption: kinds.join(' / ') || '未登记', count: matches.length,
        css: 'drawer ' + (visibleStatus ? tone[visibleStatus] : 'muted')
      }
    })
    const rows = Array.from({ length: 15 }, (_, index) => ({
      id: index + 1, number: String(index + 1).padStart(2, '0'),
      cells: cells.slice(index * 5, index * 5 + 5)
    }))
    this.setData({
      rows, searching, searchResults: result, hasResults: result.length > 0,
      metrics: filters.slice(1).map(value => ({
        value, count: counts[value], css: 'metric ' + tone[value]
      })),
      filterOptions: filters.map(value => ({
        value, css: 'chip' + (value === filter ? ' active' : '')
      }))
    })
  },

  setTab(event) {
    this.openTab(event.currentTarget.dataset.tab)
  },

  openTab(tab) {
    this.setData({
      tab,
      showCabinet: tab === 'cabinet', showDuty: tab === 'duty', showHistory: tab === 'history',
      tabs: tabs.map(item => Object.assign({}, item, { css: 'tab' + (item.id === tab ? ' active' : '') }))
    })
  },

  retry() { this.refresh() },

  search(event) {
    this.setData({ query: event.detail.value })
    this.renderCabinet()
  },

  clearSearch() {
    this.setData({ query: '' })
    this.renderCabinet()
  },

  setFilter(event) {
    this.setData({ filter: event.currentTarget.dataset.value })
    this.renderCabinet()
  },

  openDrawer(event) {
    this.setDrawer(event.currentTarget.dataset.id)
  },

  setDrawer(id) {
    const drawer = this.drawers.find(item => item.id === id)
    if (!drawer) return
    const column = this.data.columns.indexOf(id[0]) + 1
    const row = Number(id.slice(1))
    const parts = drawer.parts.map(partView)
    this.setData({
      showDrawer: true, drawer: { id, parts, hasParts: parts.length > 0, position: '从左第 ' + column + ' 列 · 从上第 ' + row + ' 层' }
    })
  },

  closeDrawer() { this.setData({ showDrawer: false }) },

  openEditor(event) {
    const { drawer, id } = event.currentTarget.dataset
    const part = this.drawers.find(item => item.id === drawer).parts.find(item => item.id === id)
    this.setData({
      showEdit: true, part: Object.assign({}, part, { drawerId: drawer }),
      cabinetOptions: markOptions(this.cabinetStates, part.cabinet),
      reserveOptions: markOptions(this.reserveStates, part.reserve),
      note: '', submitError: '', conflict: false
    })
  },

  closeEditor() {
    if (!this.data.saving) this.setData({ showEdit: false, submitError: '' })
  },

  pickCabinet(event) {
    const value = event.currentTarget.dataset.value
    this.setData({
      part: Object.assign({}, this.data.part, { cabinet: value }),
      cabinetOptions: markOptions(this.cabinetStates, value)
    })
  },

  pickReserve(event) {
    const value = event.currentTarget.dataset.value
    this.setData({
      part: Object.assign({}, this.data.part, { reserve: value }),
      reserveOptions: markOptions(this.reserveStates, value)
    })
  },

  setLocation(event) {
    this.setData({ part: Object.assign({}, this.data.part, { location: event.detail.value }) })
  },

  setNote(event) { this.setData({ note: event.detail.value }) },

  async savePart() {
    if (this.data.saving) return
    const { part, note } = this.data
    this.setData({ saving: true, submitError: '' })
    try {
      const updated = await this.api('/api/part', {
        id: part.id, cabinet: part.cabinet, reserve: part.reserve,
        location: part.location, version: part.version, note
      })
      const stored = this.drawers.find(item => item.id === part.drawerId).parts.find(item => item.id === part.id)
      Object.assign(stored, updated)
      this.renderCabinet()
      if (this.data.showDrawer) this.setDrawer(part.drawerId)
      this.setData({ showEdit: false })
      tt.showToast({ title: '更新已保存', icon: 'success' })
      await this.loadHistory()
    } catch (error) {
      this.setData({ submitError: error.message, conflict: error.status === 409 })
    } finally {
      this.setData({ saving: false })
    }
  },

  async reloadPart() {
    const { id, drawerId } = this.data.part
    await this.refresh()
    if (this.data.error) return
    this.openEditor({ currentTarget: { dataset: { drawer: drawerId, id } } })
    this.setData({ conflict: false })
  },

  openInspection() {
    this.setData({ showInspection: true, inspectionNote: '', submitError: '' })
  },

  closeInspection() {
    if (!this.data.saving) this.setData({ showInspection: false, submitError: '' })
  },

  setInspectionNote(event) { this.setData({ inspectionNote: event.detail.value }) },

  async saveInspection() {
    if (this.data.saving) return
    this.setData({ saving: true, submitError: '' })
    try {
      const result = await this.api('/api/inspection', { day: this.data.today.day, note: this.data.inspectionNote })
      this.setDuty(result.duty)
      this.setData({ showInspection: false })
      tt.showToast({ title: '巡检已提交', icon: 'success' })
    } catch (error) {
      this.setData({ submitError: error.message })
    } finally {
      this.setData({ saving: false })
    }
  },

  setPeriod(event) {
    const historyPeriod = event.currentTarget.dataset.period
    this.setData({
      historyPeriod, history: [], nextCursor: null,
      allPeriodClass: historyPeriod === 'all' ? 'chip active' : 'chip',
      lastPeriodClass: historyPeriod === 'last' ? 'chip active' : 'chip'
    })
    this.loadHistory()
  },

  moreHistory() {
    if (this.data.nextCursor && !this.data.historyBusy) this.loadHistory(this.data.nextCursor)
  },

  reloadHistory() { this.loadHistory() },

  async loadHistory(before) {
    const period = this.data.historyPeriod
    const request = this.historyRequest = (this.historyRequest || 0) + 1
    this.setData({ historyBusy: true, historyError: '', historyEmpty: false })
    try {
      let url = '/api/history?period=' + period
      if (before) url += '&before=' + before
      const result = await this.api(url)
      if (request !== this.historyRequest) return
      const entries = result.entries.map(row => ({
        id: row.id, date: formattedTime(row.at), actor: row.actor, note: row.note,
        title: row.part ? row.part.drawerId + ' · ' + row.part.kind + ' ' + row.part.spec : row.part_id,
        detail: row.fieldName + ' · ' + (row.previous || '未填写') + ' → ' + (row.value || '未填写'),
        css: 'history-dot ' + (tone[row.value] || 'pending')
      }))
      const history = before ? this.data.history.concat(entries) : entries
      this.setData({
        history, recent: period === 'all' ? history.slice(0, 3) : this.data.recent,
        nextCursor: result.next, historyEmpty: history.length === 0
      })
    } catch (error) {
      if (request === this.historyRequest) this.setData({ historyError: error.message })
    } finally {
      if (request === this.historyRequest) this.setData({ historyBusy: false })
    }
  },

  showRecentHistory() {
    this.openTab('history')
    if (this.data.historyPeriod !== 'all') this.setPeriod({ currentTarget: { dataset: { period: 'all' } } })
  },

  showCabinetPhoto() { this.setData({ showPhoto: true }) },
  closePhoto() { this.setData({ showPhoto: false }) },
  noop() {}
})

