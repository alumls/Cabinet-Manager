import { mountCabinet, showToast } from '/cabinet-view.js'

const tone = {
  '充足': 'good', '告急': 'low', '无库存': 'out-of-stock',
  '已下单': 'ordered', '待盘点': 'pending', '正常': 'good', '螺丝混在一起了QAQ': 'out-of-stock'
}
const tabs = [
  { id: 'cabinet', label: '螺丝柜' },
  { id: 'duty', label: '值日排班' },
  { id: 'history', label: '变更日志' }
]
const settingsSections = [
  { id: 'account', label: '账号' },
  { id: 'members', label: '成员权限', requiresManagement: true },
  { id: 'about', label: '关于' },
  { id: 'feedback', label: '反馈后台', requiresAdmin: true }
]
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const calendarWeekdays = ['一', '二', '三', '四', '五', '六', '日']
const dayMilliseconds = 24 * 60 * 60 * 1000

function shortDate(day) {
  return day.slice(5).replace('-', '.')
}

function formattedTime(iso, includeYear = false) {
  const china = new Date(new Date(iso).getTime() + 8 * 3600 * 1000).toISOString()
  return china.slice(includeYear ? 0 : 5, 16).replace('T', ' ')
}

function dutyStatus(day, now) {
  if (!day.scheduled) return { type: 'unassigned', label: '—', css: 'duty-status unassigned' }
  if (day.completed) return { type: 'done', label: '已巡检', css: 'duty-status badge good' }
  if (day.deadline <= now) return { type: 'missed', label: '未巡检', css: 'duty-status badge out-of-stock' }
  return { type: 'pending', label: '待巡检', css: 'duty-status badge pending' }
}

function dutyInitial(day) {
  return day.scheduled ? Array.from(day.name)[0] : ''
}

function shiftMonth(month, offset) {
  const date = new Date(month + '-01T00:00:00Z')
  date.setUTCMonth(date.getUTCMonth() + offset)
  return date.toISOString().slice(0, 7)
}

function dutyCalendar(month, entries, today, selected, lastDay, now) {
  const start = new Date(month + '-01T00:00:00Z')
  const next = new Date(shiftMonth(month, 1) + '-01T00:00:00Z')
  const offset = (start.getUTCDay() + 6) % 7
  const count = Math.ceil((offset + (next - start) / dayMilliseconds) / 7) * 7
  const saved = new Map(entries.map(entry => [entry.day, entry]))
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(start.getTime() + (index - offset) * dayMilliseconds)
    const day = date.toISOString().slice(0, 10)
    const entry = saved.get(day)
    const unavailable = day > lastDay
    const status = dutyStatus({ ...entry, scheduled: Boolean(entry) }, now)
    const css = ['calendar-day']
    if (!day.startsWith(month)) css.push('outside-month')
    if (day === today) css.push('is-today')
    return {
      day, number: date.getUTCDate(), unavailable, selected: day === selected, css: css.join(' '),
      label: entry ? `${day} · ${status.label}` : day,
      showDot: Boolean(entry), dotClass: `calendar-dot ${status.type}`
    }
  })
}

function changeView(row) {
  const previous = row.previous || '未填写'
  const current = row.value || '未填写'
  const statusTone = tone[row.value] || ''
  return {
    id: row.id, date: formattedTime(row.at), actor: row.actor, note: row.note,
    title: row.part ? row.part.drawerId + ' · ' + row.part.kind + ' ' + row.part.spec : `${row.part_id}·抽屉`,
    previous, current, detail: `${row.fieldName} · ${previous} → ${current}`,
    badgeClass: 'badge ' + statusTone, css: 'history-dot ' + statusTone
  }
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

function statusOf(drawer) {
  const states = [drawer.status, ...drawer.parts.map(part => part.cabinet)]
  for (const color of ['out-of-stock', 'low', 'ordered', 'pending', 'good']) {
    const status = states.find(state => tone[state] === color)
    if (status) return status
  }
}

function markOptions(options, selected) {
  return options.map(value => {
    const picked = value === selected
    return { value, selected: picked, css: picked ? 'choice picked' : 'choice' }
  })
}

function selectOptions(options, selected) {
  return options.map(option => ({ ...option, selected: option.value === selected }))
}

function dutyPickerOptions(members, query, selected) {
  const term = query.trim().toLowerCase()
  const matches = members.filter(member => member.label.toLowerCase().includes(term))
  return selectOptions(matches, selected)
}

mountCabinet({
  data: {
    tab: 'cabinet', tabs, showCabinet: true, showDuty: false, showHistory: false,
    loading: true, ready: false, error: '', query: '', filter: '全部',
    userPage: false, canWrite: false, profile: null, members: [], roleBusy: false, roleStatus: '', roleMessage: '',
    settingsSection: 'account', memberQuery: '', filteredMembers: [],
    project: null, showFeedbackForm: false, feedbackText: '', feedbackRequestId: '', feedbackSaving: false, feedbackSubmitError: '',
    canViewFeedback: false, feedbackItems: [], feedbackNext: null, feedbackLoading: false, feedbackListError: '',
    get feedbackSubmitDisabled() { return this.feedbackSaving || !this.feedbackText.trim() },
    get feedbackEmpty() { return !this.feedbackLoading && !this.feedbackListError && this.feedbackItems.length === 0 },
    rows: [], previewRows: [], searchResults: [], searching: false, metrics: [], columns: ['A', 'B', 'C', 'D', 'E'],
    filterOptions: [],
    history: [], recent: [], historyPeriod: 'all', historyError: '', historyBusy: false,
    allPeriodClass: 'chip active', lastPeriodClass: 'chip', historyEmpty: false,
    dutyAvatarUrl: '', weekdays, calendarWeekdays, dutyMonth: '', dutySelectedDay: '', dutyCalendarDays: [],
    dutyMonthLoading: false, dutyMonthError: '', dutyDayLoading: false, dutyDayError: '', dutyDay: null,
    dutyEditing: false, dutyEdit: null, dutyEditSaving: false, dutyEditError: '',
    get dutyEditSaveDisabled() { return this.dutyEditSaving || this.dutyEdit?.openId == null },
    showDrawer: false, showEdit: false, showInspection: false, inspectionActions: [], inspectionTarget: null,
    inventoryEdit: null,
    get inventorySaveDisabled() { return !this.canWrite || this.saving || this.inventoryEdit?.status == null },
    note: '', inspectionNote: '', confirmingWithdrawal: false, submitError: '', saving: false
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
    const canViewFeedback = profile?.role === 'admin'
    this.setData({
      profile: profile ? { ...profile, initial: Array.from(profile.name)[0] } : null,
      canWrite, canViewFeedback, demoAccounts, canSwitchDemo: Boolean(demoAccounts?.length),
      ...(!canWrite ? { showEdit: false, showInspection: false } : {}),
      ...(!canViewFeedback ? { feedbackItems: [], feedbackNext: null, feedbackLoading: false, feedbackListError: '' } : {})
    })
    if (!profile?.canManage && this.data.dutyEditing) this.setDutyEditing(false)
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
          options: selectOptions(this.allowedRoles, draft)
        }
      })
      this.setMemberList(members)
      this.setData({ ready: true, userOpenId: result.openId || '—', project: result.project })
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
      this.setMemberList(this.data.members.map(item => item === member ? { ...item, avatarUrl: '' } : item))
    }
  },

  selectSettingsSection(event) {
    this.openSettingsSection(event.currentTarget.dataset.section)
  },

  openSettingsSection(section) {
    const sections = settingsSections.filter(item =>
      (!item.requiresManagement || this.data.profile?.canManage) && (!item.requiresAdmin || this.data.canViewFeedback)
    )
    const active = sections.some(item => item.id === section) ? section : 'account'
    this.setData({
      settingsSection: active,
      settingsOptions: sections.map(item => ({ ...item, active: item.id === active })),
      showAccountSettings: active === 'account',
      showMemberSettings: active === 'members',
      showAboutSettings: active === 'about',
      showFeedbackSettings: active === 'feedback'
    })
    if (active === 'feedback') void this.loadFeedback()
  },

  openFeedbackForm() {
    this.setData({ showFeedbackForm: true, feedbackText: '', feedbackRequestId: '', feedbackSubmitError: '' })
  },

  closeFeedbackForm() {
    if (!this.data.feedbackSaving) this.setData({ showFeedbackForm: false, feedbackSubmitError: '' })
  },

  setFeedbackText(event) {
    const feedbackText = event.detail.value
    const feedbackRequestId = feedbackText.trim() === this.data.feedbackText.trim() ? this.data.feedbackRequestId : ''
    this.setData({ feedbackText, feedbackRequestId })
  },

  async submitFeedback() {
    if (!this.data.showFeedbackForm || this.data.feedbackSubmitDisabled) return
    const message = this.data.feedbackText.trim()
    this.setData({ feedbackSaving: true, feedbackSubmitError: '' })
    try {
      const requestId = this.data.feedbackRequestId || crypto.randomUUID()
      this.setData({ feedbackRequestId: requestId })
      await this.api('/api/user/feedback', { requestId, message })
      this.setData({ showFeedbackForm: false, feedbackText: '', feedbackRequestId: '' })
      showToast('反馈已提交')
    } catch (error) {
      this.setData({ feedbackSubmitError: error.message })
    } finally {
      this.setData({ feedbackSaving: false })
    }
  },

  refreshFeedback() { return this.loadFeedback() },

  moreFeedback() {
    if (!this.data.feedbackLoading && this.data.feedbackNext) return this.loadFeedback(this.data.feedbackNext)
  },

  async loadFeedback(before) {
    if (!this.data.canViewFeedback) return
    const request = this.feedbackRequest = (this.feedbackRequest ?? 0) + 1
    this.setData({ feedbackLoading: true, feedbackListError: '' })
    const query = before ? '?before=' + encodeURIComponent(before) : ''
    try {
      const { items, next } = await this.api('/api/user/feedback' + query)
      if (request !== this.feedbackRequest || !this.data.canViewFeedback) return
      const page = items.map(item => ({ ...item, time: formattedTime(item.at, true) }))
      this.setData({ feedbackItems: before ? [...this.data.feedbackItems, ...page] : page, feedbackNext: next })
    } catch (error) {
      if (request === this.feedbackRequest && this.data.canViewFeedback) {
        this.setData({ feedbackListError: error.message })
      }
    } finally {
      if (request === this.feedbackRequest) this.setData({ feedbackLoading: false })
    }
  },

  setMemberList(members, memberQuery = this.data.memberQuery) {
    const term = memberQuery.trim().toLowerCase()
    const filteredMembers = term ? members.filter(member =>
      member.name.toLowerCase().includes(term) || member.openId.toLowerCase().includes(term)
    ) : members
    this.setData({ members, memberQuery, filteredMembers })
  },

  searchMembers(event) {
    this.setMemberList(this.data.members, event.detail.value)
  },

  clearMemberSearch() {
    this.setMemberList(this.data.members, '')
    queueMicrotask(() => document.getElementById('member-search')?.focus({ preventScroll: true }))
  },

  selectMemberRole(event) {
    const { openId } = event.currentTarget.dataset
    const { value } = event.detail
    this.setData({ roleMessage: '' })
    this.setMemberList(this.data.members.map(member =>
      member.openId === openId ? {
        ...member, draft: value, unchanged: member.role === value, options: selectOptions(this.allowedRoles, value)
      } : member
    ))
  },

  async saveMemberRole(event) {
    if (this.data.roleBusy) return
    const { openId } = event.currentTarget.dataset
    const selected = this.data.members.find(member => member.openId === openId)
    if (!selected?.editable || selected.unchanged) return
    this.setData({ roleBusy: true, roleStatus: '正在保存权限…', roleMessage: '' })
    try {
      const { role, roleLabel } = await this.api('/api/user/role', { openId, role: selected.draft, expectedRole: selected.role })
      this.setMemberList(this.data.members.map(member =>
        member.openId === openId ? { ...member, role, roleLabel, unchanged: member.draft === role } : member
      ))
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
      this.drawerStates = result.drawerStates ?? []
      this.setProfile(result)
      this.setDuty(result.duty)
      this.renderCabinet()
      if (this.data.showDrawer) this.setDrawer(this.data.drawer.id)
      this.setData({ ready: true })
      if (!result.demo) void this.loadDutyAvatar(result.duty.today.day)
      if (this.data.showDuty) this.reloadDutyHistory()
      await this.loadHistory()
    } catch (error) {
      this.setData({ error: error.message })
    } finally {
      this.setData({ loading: false })
    }
  },

  async loadDutyAvatar(day) {
    const request = this.dutyAvatarRequest = (this.dutyAvatarRequest || 0) + 1
    try {
      const result = await this.api('/api/duty-avatar')
      if (request === this.dutyAvatarRequest && result.day === day && this.data.today?.day === day) {
        this.setData({ dutyAvatarUrl: result.avatarUrl })
      }
    } catch {
      // The duty card can display its placeholder without an avatar.
    }
  },

  hideDutyAvatar() { this.setData({ dutyAvatarUrl: '' }) },

  setDuty(duty) {
    const now = duty.now ?? new Date().toISOString()
    this.dutyClockOffset = Date.parse(now) - Date.now()
    clearTimeout(this.dutyRefreshTimer)
    const refreshDelay = Date.parse(duty.refreshAt) - Date.parse(now)
    if (refreshDelay > 0) this.dutyRefreshTimer = setTimeout(() => { void this.refresh() }, refreshDelay + 50)
    const inspectionActions = this.data.canWrite ? (duty.inspections ?? []).map(inspection => {
      const date = inspection.day === duty.today.day ? '今日' : '昨日'
      const action = inspection.completed ? '编辑' : '提交'
      return { ...inspection, label: `${action}${date}巡检`, buttonClass: inspection.completed ? 'secondary' : 'primary' }
    }) : []
    const weekView = (title, week) => ({
      title,
      range: shortDate(week[0].day) + ' – ' + shortDate(week.at(-1).day),
      days: week.map(day => ({
        ...day, initial: dutyInitial(day), status: dutyStatus(day, now),
        canPick: this.data.dutyEditing && Boolean(day.edit)
      }))
    })
    this.dutyMembers = [...(duty.members ?? []).map(person => ({
      value: person.openId, label: person.name, initial: Array.from(person.name)[0],
      avatarUrl: person.avatarUrl, roleLabel: person.roleLabel
    })), { value: '', label: '—' }]
    this.setData({
      today: duty.today, inspectionActions, dutyLastDay: duty.lastDay ?? duty.next.at(-1).day,
      dutyAvatarUrl: this.data.today?.day === duty.today.day ? this.data.dutyAvatarUrl : '',
      dutyWeeks: [weekView('本周', duty.current), weekView('下周', duty.next)],
      todayDate: duty.today.day.slice(5).replace('-', '月') + '日'
    })
  },

  setDutyEditing(editing) {
    const dutyWeeks = this.data.dutyWeeks.map(week => ({
      ...week, days: week.days.map(day => ({ ...day, canPick: editing && Boolean(day.edit) }))
    }))
    this.setData({ dutyEditing: editing, dutyWeeks, dutyEdit: null, dutyEditError: '' })
  },

  toggleDutyEditing() {
    if (this.data.profile?.canManage && !this.data.dutyEditSaving) this.setDutyEditing(!this.data.dutyEditing)
  },

  openDutyEditor(event) {
    const { day } = event.currentTarget.dataset
    const entry = this.data.dutyWeeks.flatMap(week => week.days).find(item => item.day === day)
    if (!entry?.canPick || !this.data.profile?.canManage) return
    const currentOption = this.dutyMembers.find(option => option.value === entry.edit.openId)
    const openId = currentOption?.value ?? null
    this.setData({ dutyEdit: {
      day, openId, expectedOpenId: entry.edit.expectedOpenId,
      selection: currentOption ?? { label: '选择值日人' }, open: true, query: '',
      options: dutyPickerOptions(this.dutyMembers, '', openId)
    }, dutyEditError: '' })
  },

  toggleDutyPicker() {
    const { dutyEdit } = this.data
    this.setData({ dutyEdit: { ...dutyEdit, open: !dutyEdit.open } })
  },

  filterDutyMembers(event) {
    const { dutyEdit } = this.data
    const query = event.detail.value
    this.setData({ dutyEdit: { ...dutyEdit, query, options: dutyPickerOptions(this.dutyMembers, query, dutyEdit.openId) } })
  },

  selectDutyMember(event) {
    const { openId } = event.currentTarget.dataset
    const { dutyEdit } = this.data
    const option = this.dutyMembers.find(member => member.value === openId)
    if (!option) return
    this.setData({ dutyEdit: {
      ...dutyEdit, openId, selection: option, open: false, query: '',
      options: dutyPickerOptions(this.dutyMembers, '', openId)
    } })
    queueMicrotask(() => document.getElementById('duty-picker-trigger')?.focus({ preventScroll: true }))
  },

  hideDutyImage(event) { event.currentTarget.hidden = true },

  closeDutyEditor() {
    if (!this.data.dutyEditSaving) this.setData({ dutyEdit: null, dutyEditError: '' })
  },

  async saveDutyAssignment() {
    const { dutyEdit, dutyEditSaving } = this.data
    if (dutyEdit?.openId == null || dutyEditSaving) return
    this.setData({ dutyEditSaving: true, dutyEditError: '' })
    const { day, openId, expectedOpenId } = dutyEdit
    try {
      const { duty } = await this.api('/api/duty/assignment', { day, openId, expectedOpenId })
      this.setDuty(duty)
      this.setData({ dutyEdit: null })
      if (day === duty.today.day) {
        this.setData({ dutyAvatarUrl: '' })
        if (!this.data.canSwitchDemo) void this.loadDutyAvatar(day)
      }
      this.refreshDutyCalendar(duty, day)
      showToast('值日排班已保存')
    } catch (error) {
      this.setData({ dutyEditError: error.message })
      if (error.status === 409) await this.loadOverview()
    } finally {
      this.setData({ dutyEditSaving: false })
    }
  },

  refreshDutyCalendar(duty, changedDay) {
    const { dutyMonth, dutySelectedDay } = this.data
    if (!dutyMonth) return
    const schedule = [...duty.current, ...duty.next]
    const updatedDays = new Set(schedule.map(day => day.day))
    this.dutyMonthEntries = [
      ...(this.dutyMonthEntries ?? []).filter(day => !updatedDays.has(day.day)),
      ...schedule.filter(day => day.scheduled)
    ]
    this.drawDutyMonth(duty.today.day, duty.now)
    void this.loadDutyMonth(dutyMonth)
    if (dutySelectedDay >= changedDay) void this.loadDutyDay(dutySelectedDay)
  },

  reloadDutyHistory() {
    if (this.data.today) this.showDutyDate(this.data.dutySelectedDay || this.data.today.day, true)
  },

  showDutyDate(day, refreshMonth = false) {
    const month = day.slice(0, 7)
    this.setData({ dutySelectedDay: day })
    if (refreshMonth || month !== this.data.dutyMonth || !this.dutyMonthEntries) void this.loadDutyMonth(month)
    else this.drawDutyMonth(this.data.today.day)
    void this.loadDutyDay(day)
  },

  selectDutyDate(event) {
    this.showDutyDate(event.currentTarget.dataset.day)
  },

  moveDutyMonth(event) {
    const month = shiftMonth(this.data.dutyMonth, Number(event.currentTarget.dataset.offset))
    const today = this.data.today.day
    if (month <= this.data.dutyLastDay.slice(0, 7)) this.showDutyDate(month === today.slice(0, 7) ? today : `${month}-01`)
  },

  goToDutyToday() { this.showDutyDate(this.data.today.day, true) },

  drawDutyMonth(today, now = new Date(Date.now() + this.dutyClockOffset).toISOString()) {
    const { dutyMonth, dutySelectedDay, dutyLastDay } = this.data
    this.setData({ dutyCalendarDays: dutyCalendar(dutyMonth, this.dutyMonthEntries ?? [], today, dutySelectedDay, dutyLastDay, now) })
  },

  async loadDutyMonth(month) {
    const request = this.dutyMonthRequest = (this.dutyMonthRequest || 0) + 1
    const [year, number] = month.split('-')
    if (month !== this.data.dutyMonth) this.dutyMonthEntries = null
    this.setData({
      dutyMonth: month, dutyYear: year, dutyMonthNumber: Number(number),
      dutyMonthLoading: true, dutyMonthError: '',
      dutyNextMonthDisabled: month >= this.data.dutyLastDay.slice(0, 7)
    })
    this.drawDutyMonth(this.data.today.day)
    try {
      const result = await this.api('/api/duty/history?month=' + encodeURIComponent(month))
      if (request !== this.dutyMonthRequest) return
      this.dutyMonthEntries = result.days
      const lastDay = result.lastDay ?? this.data.dutyLastDay
      this.setData({ dutyLastDay: lastDay, dutyNextMonthDisabled: month >= lastDay.slice(0, 7) })
      this.drawDutyMonth(result.today, result.now)
    } catch (error) {
      if (request === this.dutyMonthRequest) this.setData({ dutyMonthError: error.message })
    } finally {
      if (request === this.dutyMonthRequest) this.setData({ dutyMonthLoading: false })
    }
  },

  async loadDutyDay(day, before) {
    const request = this.dutyDayRequest = (this.dutyDayRequest || 0) + 1
    const previous = before ? this.data.dutyDay.changes : []
    this.setData({ ...(!before ? { dutyDay: null } : {}), dutyDayLoading: true, dutyDayError: '' })
    try {
      const url = '/api/duty/history/day?day=' + encodeURIComponent(day) + (before ? '&before=' + before : '')
      const result = await this.api(url)
      if (request !== this.dutyDayRequest) return
      this.setData({ dutyDay: {
        day, name: result.name || '—', initial: dutyInitial(result), avatarUrl: result.avatarUrl, status: dutyStatus(result, result.now),
        time: result.completed ? formattedTime(result.completed) : '—', note: result.note || '—',
        changes: previous.concat(result.changes.map(changeView)), next: result.next
      } })
    } catch (error) {
      if (request === this.dutyDayRequest) this.setData({ dutyDayError: error.message })
    } finally {
      if (request === this.dutyDayRequest) this.setData({ dutyDayLoading: false })
    }
  },

  moreDutyChanges() {
    const { dutyDay, dutyDayLoading } = this.data
    if (dutyDay?.next && !dutyDayLoading) return this.loadDutyDay(dutyDay.day, dutyDay.next)
  },

  retryDutyDay() {
    if (this.data.dutyDay) return this.moreDutyChanges()
    if (!this.data.dutyDayLoading) return this.loadDutyDay(this.data.dutySelectedDay)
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
      const status = statusOf(drawer)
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
    if (tab !== 'duty' && this.data.dutyEditing) this.setDutyEditing(false)
    this.setData({
      tab,
      showCabinet: tab === 'cabinet', showDuty: tab === 'duty', showHistory: tab === 'history',
      tabs: tabs.map(item => ({ ...item, active: item.id === tab, css: item.id === tab ? 'tab active' : 'tab' }))
    })
    if (tab === 'duty') this.reloadDutyHistory()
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
    const layer = id.slice(1).padStart(2, '0')
    const parts = drawer.parts.map(partView)
    this.setData({
      showDrawer: true, drawer: {
        id, parts, hasParts: parts.length > 0, position: `${id[0]} 列 · 第 ${layer} 层`,
        hasDrawerStatus: this.drawerStates.length > 0,
        statusLabel: drawer.status, statusTone: tone[drawer.status]
      }
    })
  },

  closeDrawer() { this.setData({ showDrawer: false }) },

  openEditor(event) {
    const { drawer, id } = event.currentTarget.dataset
    this.editInventory(drawer, id)
  },

  editInventory(drawerId, partId) {
    if (!this.data.canWrite) return
    const drawer = this.drawers.find(item => item.id === drawerId)
    const part = partId ? drawer?.parts.find(item => item.id === partId) : null
    if (!drawer || (partId && !part)) return
    const status = part ? part.cabinet : drawer.status
    const states = part ? this.cabinetStates : this.drawerStates
    if (!states.length) return
    this.setData({
      showEdit: true, inventoryEdit: {
        drawerId, partId, status, states, version: part ? part.version : drawer.statusVersion,
        title: part ? `${part.kind} ${part.spec}` : `${drawerId} 抽屉`,
        caption: part ? `${drawerId} 抽屉 · 更新库存` : '更新库存',
        fieldLabel: part ? '柜内状态' : '抽屉状态',
        notePlaceholder: part ? '例如 已补充一袋（可选）' : '例如 已分拣螺丝（可选）'
      },
      inventoryOptions: markOptions(states, status),
      note: '', submitError: '', conflict: false
    })
  },

  closeEditor() {
    if (!this.data.saving) this.setData({ showEdit: false, inventoryEdit: null, submitError: '' })
  },

  pickInventoryStatus(event) {
    const value = event.currentTarget.dataset.value
    const { inventoryEdit } = this.data
    this.setData({
      inventoryEdit: { ...inventoryEdit, status: value },
      inventoryOptions: markOptions(inventoryEdit.states, value)
    })
  },

  setNote(event) { this.setData({ note: event.detail.value }) },

  async saveInventoryStatus() {
    if (this.data.inventorySaveDisabled) return
    const { inventoryEdit, note } = this.data
    const { drawerId, partId, status, version } = inventoryEdit
    this.setData({ saving: true, submitError: '' })
    try {
      const updated = partId
        ? await this.api('/api/part', { id: partId, cabinet: status, version, note })
        : await this.api('/api/drawer', { id: drawerId, status, statusVersion: version, note })
      const drawer = this.drawers.find(item => item.id === drawerId)
      const target = partId ? drawer.parts.find(item => item.id === partId) : drawer
      Object.assign(target, updated)
      this.renderCabinet()
      if (this.data.showDrawer && this.data.drawer.id === drawerId) this.setDrawer(drawerId)
      this.setData({ showEdit: false, inventoryEdit: null })
      showToast('更新已保存')
      await this.loadHistory()
    } catch (error) {
      this.setData({ submitError: error.message, conflict: error.status === 409 })
    } finally {
      this.setData({ saving: false })
    }
  },

  async reloadInventoryEdit() {
    const edit = this.data.inventoryEdit
    await this.refresh()
    if (this.data.error) return
    if (this.data.showEdit && this.data.inventoryEdit === edit) this.editInventory(edit.drawerId, edit.partId)
  },

  openInspection(event) {
    const { day } = event.currentTarget.dataset
    const inspection = this.data.inspectionActions.find(item => item.day === day)
    if (!inspection) return
    this.setData({
      showInspection: true, inspectionTarget: {
        ...inspection, deadlineLabel: formattedTime(inspection.deadline),
        title: inspection.completed ? '编辑巡检' : '提交巡检',
        saveLabel: inspection.completed ? '保存备注' : '确认提交'
      },
      inspectionNote: inspection.note ?? '', confirmingWithdrawal: false, submitError: ''
    })
  },

  closeInspection() {
    if (!this.data.saving) this.setData({ showInspection: false, inspectionTarget: null, submitError: '' })
  },

  setInspectionNote(event) { this.setData({ inspectionNote: event.detail.value }) },

  confirmInspectionWithdrawal() {
    if (!this.data.saving && this.data.inspectionTarget?.completed) {
      this.setData({ confirmingWithdrawal: true, submitError: '' })
    }
  },

  cancelInspectionWithdrawal() {
    if (!this.data.saving) this.setData({ confirmingWithdrawal: false, submitError: '' })
  },

  saveInspection() { return this.changeInspection(this.data.inspectionTarget?.completed ? 'edit' : 'submit') },

  withdrawInspection() {
    if (this.data.confirmingWithdrawal) return this.changeInspection('withdraw')
  },

  async changeInspection(action) {
    const { inspectionTarget, inspectionNote, saving } = this.data
    if (saving || !inspectionTarget) return
    this.setData({ saving: true, submitError: '' })
    try {
      const result = await this.api('/api/inspection', {
        day: inspectionTarget.day, action, note: inspectionNote,
        expectedCompleted: inspectionTarget.completed, expectedNote: inspectionTarget.note
      })
      this.setDuty(result.duty)
      if (this.data.showDuty) this.reloadDutyHistory()
      this.setData({ showInspection: false, inspectionTarget: null })
      showToast({ submit: '巡检已提交', edit: '巡检备注已保存', withdraw: '巡检已撤回' }[action])
    } catch (error) {
      this.setData({ submitError: error.message })
      if (error.status === 409 || error.status === 403) await this.refresh()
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
      const entries = result.entries.map(changeView)
      const history = before ? this.data.history.concat(entries) : entries
      const recent = result.recent?.map(changeView) ?? (period === 'all' ? history.slice(0, 5) : this.data.recent)
      this.setData({
        history, recent, nextCursor: result.next, historyEmpty: history.length === 0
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

