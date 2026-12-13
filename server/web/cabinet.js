import { mountCabinet, showToast } from '/cabinet-view.js'

const tone = {
  '充足': 'good', '告急': 'low', '无库存': 'out-of-stock',
  '已下单': 'ordered', '待盘点': 'pending'
}
const tabs = [
  { id: 'cabinet', label: '螺丝柜' },
  { id: 'duty', label: '值日排班' },
  { id: 'history', label: '变更日志' }
]
const settingsSections = [
  { id: 'account', label: '账号' },
  { id: 'members', label: '成员权限', requiresManagement: true }
]
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

function shortDate(day) {
  return day.slice(5).replace('-', '.')
}

function formattedTime(iso) {
  const china = new Date(new Date(iso).getTime() + 8 * 3600 * 1000).toISOString()
  return china.slice(5, 16).replace('T', ' ')
}

function normalize(query) {
  return query.trim().toLowerCase().replace(/[×＊*]/g, 'x').replace(/\s+/g, '')
}

function partView(part) {
  return Object.assign({}, part, { cabinetTone: tone[part.cabinet] })
}

function includesQuery(part, drawer, query) {
  return !query || normalize(part.kind + part.spec).includes(query) ||
    normalize(part.spec.replace(/^[HC]/, '')).includes(query) ||
    normalize(drawer.id) === query
}

function statusOf(parts) {
  return ['无库存', '告急', '已下单', '待盘点', '充足'].find(status => parts.some(part => part.cabinet === status))
}

function markOptions(options, selected) {
  return options.map(value => {
    const picked = value === selected
    return { value, selected: picked, css: picked ? 'choice picked' : 'choice' }
  })
}

function roleOptions(roles, selected) {
  return roles.map(option => ({ ...option, selected: option.value === selected }))
}

mountCabinet({
  data: {
    tab: 'cabinet', tabs, showCabinet: true, showDuty: false, showHistory: false,
    loading: true, ready: false, error: '', query: '', filter: '全部',
    userPage: false, canWrite: false, profile: null, members: [], roleBusy: false, roleStatus: '', roleMessage: '',
    settingsSection: 'account',
    rows: [], previewRows: [], searchResults: [], searching: false, metrics: [], columns: ['A', 'B', 'C', 'D', 'E'],
    filterOptions: [],
    history: [], recent: [], historyPeriod: 'all', historyError: '', historyBusy: false,
    allPeriodClass: 'chip active', lastPeriodClass: 'chip', historyEmpty: false,
    dutyAvatarUrl: '',
    showDrawer: false, showEdit: false, showInspection: false, showPhoto: false,
    note: '', inspectionNote: '', submitError: '', saving: false
  },

  onLoad() {
    const userPage = window.location.pathname === '/user'
    this.setData({ userPage })
    if (userPage) document.title = '设置 · 螺丝柜管理'
    else this.openTab('cabinet')
    this.refresh()

    if (typeof EventSource === 'function') {
      const roleUpdates = new EventSource('/api/user/role-events')
      roleUpdates.onmessage = async event => {
        if (this.refreshing) await this.refreshing
        if (this.data.profile?.role !== event.data) await this.refresh(true)
      }
      roleUpdates.addEventListener('access-revoked', () => {
        roleUpdates.close()
        window.location.replace('/')
      })
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.data.ready) void this.refresh(true)
    })
  },

  async api(path, body) {
    let response
    try {
      response = await fetch(path, body ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      } : undefined)
    } catch {
      throw new Error('连接失败，请检查网络后重试')
    }
    const data = await response.json().catch(() => null)
    if (response.status === 401) window.location.replace('/')
    if (!response.ok || !data || data.error) {
      throw Object.assign(new Error(data?.error || '请求失败，请重试'), { status: response.status })
    }
    return data
  },

  async refresh(keepDrafts = false) {
    if (this.refreshing) return this.refreshing
    this.refreshing = this.data.userPage ? this.loadUser(keepDrafts) : this.loadOverview()
    try { await this.refreshing } finally { this.refreshing = null }
  },

  setProfile({ profile, demoAccounts }) {
    const canWrite = profile?.canWrite ?? false
    this.setData({
      profile: profile ? { ...profile, initial: Array.from(profile.name)[0] } : null,
      canWrite, demoAccounts, canSwitchDemo: Boolean(demoAccounts?.length),
      ...(!canWrite ? { showEdit: false, showInspection: false } : {})
    })
  },

  hideAvatar() {
    if (this.data.profile?.avatarUrl) {
      this.setData({ profile: { ...this.data.profile, avatarUrl: '' } })
    }
  },

  async switchDemoAccount(event) {
    try {
      await this.api('/api/demo/account', { openId: event.detail.value })
      window.location.assign(this.data.userPage ? '/user' : '/')
    } catch (error) {
      this.setData({ error: error.message })
    }
  },

  async loadUser(keepDrafts = false) {
    this.setData({ loading: true, ready: false, error: '' })
    try {
      const result = await this.api('/api/user')
      this.setProfile(result)
      this.openSettingsSection(this.data.settingsSection)
      this.allowedRoles = result.allowedRoles
      const previous = new Map(keepDrafts ? this.data.members.map(member => [member.openId, member]) : [])
      const members = result.members.map(member => {
        const existing = previous.get(member.openId)
        const draft = member.editable && existing?.role === member.role ? existing.draft : member.role
        return {
          ...member, draft, initial: Array.from(member.name)[0], unchanged: draft === member.role,
          options: roleOptions(this.allowedRoles, draft)
        }
      })
      this.setData({ ready: true, userOpenId: result.openId || '—', members })
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  async syncFeishuMembers() {
    if (!this.data.profile?.canSyncFeishu || this.data.roleBusy) return
    this.setData({ roleBusy: true, roleStatus: '正在更新飞书信息…', roleMessage: '' })
    try {
      const result = await this.api('/api/user/sync-feishu', {})
      if (result.demo) {
        showToast('本地演示使用示例成员')
        return
      }
      await this.loadUser(true)
      const skipped = result.skipped ? `，${result.skipped} 位未返回资料` : ''
      showToast(`已同步 ${result.updated} 位成员${skipped}`)
    } catch (error) {
      this.setData({ roleMessage: error.message })
    } finally {
      this.setData({ roleBusy: false, roleStatus: '' })
    }
  },

  hideMemberAvatar(event) {
    const { openId } = event.currentTarget.dataset
    const source = event.currentTarget.getAttribute('src')
    const member = this.data.members.find(item => item.openId === openId)
    if (member?.avatarUrl === source) {
      this.setData({ members: this.data.members.map(item => item === member ? { ...item, avatarUrl: '' } : item) })
    }
  },

  selectSettingsSection(event) {
    this.openSettingsSection(event.currentTarget.dataset.section)
  },

  openSettingsSection(section) {
    const sections = settingsSections.filter(item => !item.requiresManagement || this.data.profile?.canManage)
    const active = sections.some(item => item.id === section) ? section : 'account'
    this.setData({
      settingsSection: active,
      settingsOptions: sections.map(item => ({ ...item, active: item.id === active })),
      showAccountSettings: active === 'account',
      showMemberSettings: active === 'members'
    })
  },

  selectMemberRole(event) {
    const { openId } = event.currentTarget.dataset
    const { value } = event.detail
    this.setData({ roleMessage: '', members: this.data.members.map(member =>
      member.openId === openId ? {
        ...member, draft: value, unchanged: member.role === value, options: roleOptions(this.allowedRoles, value)
      } : member
    ) })
  },

  async saveMemberRole(event) {
    if (this.data.roleBusy) return
    const { openId } = event.currentTarget.dataset
    const selected = this.data.members.find(member => member.openId === openId)
    if (!selected?.editable || selected.unchanged) return
    this.setData({ roleBusy: true, roleStatus: '正在保存权限…', roleMessage: '' })
    try {
      const { role, roleLabel } = await this.api('/api/user/role', { openId, role: selected.draft, expectedRole: selected.role })
      this.setData({ members: this.data.members.map(member =>
        member.openId === openId ? { ...member, role, roleLabel, unchanged: member.draft === role } : member
      ) })
      showToast('权限已保存')
    } catch (error) {
      if (error.status === 403 || error.status === 409) await this.loadUser()
      this.setData({ roleMessage: error.message })
    } finally {
      this.setData({ roleBusy: false, roleStatus: '' })
    }
  },

  async loadOverview() {
    this.setData({ error: '', loading: !this.data.ready })
    try {
      const result = await this.api('/api/overview')
      this.drawers = result.drawers
      this.cabinetStates = result.cabinetStates
      this.reserveStates = result.reserveStates
      this.setProfile(result)
      this.setDuty(result.duty)
      this.renderCabinet()
      if (this.data.showDrawer) this.setDrawer(this.data.drawer.id)
      this.setData({ ready: true })
      if (!result.demo) void this.loadDutyAvatar(result.duty.today.day)
      await this.loadHistory()
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  async loadDutyAvatar(day) {
    try {
      const result = await this.api('/api/duty-avatar')
      if (result.day === day && this.data.today?.day === day) {
        this.setData({ dutyAvatarUrl: result.avatarUrl })
      }
    } catch {
      // The duty card can display its placeholder without an avatar.
    }
  },

  hideDutyAvatar() { this.setData({ dutyAvatarUrl: '' }) },

  setDuty(duty) {
    const canInspect = this.data.canWrite && duty.today.mine && !duty.today.completed
    const weekView = (title, week, canSubmit = false) => ({
      title, canSubmit,
      range: shortDate(week[0].day) + ' – ' + shortDate(week.at(-1).day),
      days: week.map((day, index) => ({
        ...day, label: weekdays[index], shortDate: shortDate(day.day),
        rowClass: day.today ? 'duty-row is-today' : 'duty-row',
        statusLabel: day.completed ? '已巡检' : '待巡检',
        statusClass: day.completed ? 'badge good' : 'badge pending',
        showStatus: day.completed || day.today
      }))
    })
    this.setData({
      today: duty.today, canInspect,
      dutyAvatarUrl: this.data.today?.day === duty.today.day ? this.data.dutyAvatarUrl : '',
      dutyWeeks: [weekView('本周值日', duty.current, canInspect), weekView('下周值日', duty.next)],
      todayDate: duty.today.day.slice(5).replace('-', '月') + '日'
    })
  },

  renderCabinet() {
    const { query, filter } = this.data
    const filters = ['全部', ...this.cabinetStates]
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
      const status = statusOf(drawer.parts)
      const kinds = [...new Set(drawer.parts.map(part => part.kind))]
      return {
        id: drawer.id, caption: kinds.join(' / ') || '未登记', status: status || '未登记',
        css: 'drawer ' + (tone[status] || 'muted') + (filter !== '全部' && !matches.length ? ' filtered-out' : '')
      }
    })
    const rows = Array.from({ length: 15 }, (_, index) => ({
      id: index + 1, number: String(index + 1).padStart(2, '0'),
      cells: cells.slice(index * 5, index * 5 + 5)
    }))
    this.setData({
      rows, previewRows: rows.slice(0, 3), searching, searchResults: result, hasResults: result.length > 0,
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
    if (tab !== this.data.tab) window.scrollTo(0, 0)
    this.setData({
      tab,
      showCabinet: tab === 'cabinet', showDuty: tab === 'duty', showHistory: tab === 'history',
      tabs: tabs.map(item => ({ ...item, active: item.id === tab, css: item.id === tab ? 'tab active' : 'tab' }))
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

  openPhoto() { this.setData({ showPhoto: true }) },

  closePhoto() { this.setData({ showPhoto: false }) },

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
    const layer = id.slice(1).padStart(2, '0')
    const parts = drawer.parts.map(partView)
    this.setData({
      showDrawer: true, drawer: { id, parts, hasParts: parts.length > 0, position: `${id[0]} 列 · 第 ${layer} 层` }
    })
  },

  closeDrawer() { this.setData({ showDrawer: false }) },

  openEditor(event) {
    if (!this.data.canWrite) return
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
      showToast('更新已保存')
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
    if (!this.data.canInspect) return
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
      showToast('巡检已提交')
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
      const entries = result.entries.map(row => {
        const previous = row.previous || '未填写'
        const current = row.value || '未填写'
        const statusTone = row.field === 'location' ? '' : tone[row.value] || ''
        return {
          id: row.id, date: formattedTime(row.at), actor: row.actor, note: row.note,
          title: row.part ? row.part.drawerId + ' · ' + row.part.kind + ' ' + row.part.spec : row.part_id,
          fieldName: row.fieldName, previous, current,
          detail: `${row.fieldName} · ${previous} → ${current}`,
          badgeClass: 'badge ' + statusTone,
          css: 'history-dot ' + statusTone
        }
      })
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

  noop() {}
})

