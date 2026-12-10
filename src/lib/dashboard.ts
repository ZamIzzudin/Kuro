// Kuro — helper dashboard admin (Fase 4 / F4)
// Semua perhitungan waktu memakai batas hari/bulan WIB (rule #5: simpan UTC, tampil WIB).
import type { TaskStatus } from '@prisma/client'
import { formatInTimeZone } from 'date-fns-tz'
import { db } from './db'
import { TZ, dateToWibDate, wibLocalToDate } from './time'

/** Awal hari (00:00 WIB) untuk sebuah tanggal, dikembalikan sebagai Date UTC */
export function wibStartOfDay(date: Date = new Date()): Date {
  return wibLocalToDate(`${dateToWibDate(date)}T00:00`)
}

/** Awal bulan berjalan (WIB) sebagai Date UTC */
export function wibStartOfMonth(date: Date = new Date()): Date {
  return wibLocalToDate(`${formatInTimeZone(date, TZ, 'yyyy-MM')}-01T00:00`)
}

/** Awal hari N hari lalu (WIB) */
export function wibDaysAgo(days: number): Date {
  return wibStartOfDay(new Date(Date.now() - days * 86_400_000))
}

/** Kunci tanggal WIB (yyyy-MM-dd) dari sebuah Date */
function wibDayKey(date: Date): string {
  return formatInTimeZone(date, TZ, 'yyyy-MM-dd')
}

type RawEntry = { userId: string; clockInAt: Date; clockOutAt: Date | null }

/** Durasi menit sebuah entry; sesi berjalan dihitung sampai `now` */
function entryMinutes(e: RawEntry, now: Date): number {
  const end = e.clockOutAt ?? now
  return Math.max(0, Math.floor((end.getTime() - e.clockInAt.getTime()) / 60_000))
}

export type LiveSession = {
  id: string
  user: { id: string; name: string }
  subtask: { id: string; title: string; taskTitle: string; project: string; workType: string }
  clockInAt: string
  runningMinutes: number
}

/** Daftar sesi yang sedang berjalan (siapa clock in, subtask apa, sudah berapa lama) */
export async function getLiveSessions(): Promise<LiveSession[]> {
  const entries = await db.timeEntry.findMany({
    where: { clockOutAt: null },
    include: {
      user: { select: { id: true, name: true } },
      subtask: {
        include: {
          task: {
            include: {
              project: { select: { name: true } },
              workType: { select: { name: true } },
            },
          },
        },
      },
    },
    orderBy: { clockInAt: 'asc' },
  })

  const now = new Date()
  return entries.map((e) => ({
    id: e.id,
    user: { id: e.user.id, name: e.user.name },
    subtask: {
      id: e.subtask.id,
      title: e.subtask.title,
      taskTitle: e.subtask.task.title,
      project: e.subtask.task.project.name,
      workType: e.subtask.task.workType.name,
    },
    clockInAt: e.clockInAt.toISOString(),
    runningMinutes: entryMinutes(e, now),
  }))
}

export type DashboardSummary = {
  totals: { today: number; week: number; month: number }
  perUser: Array<{ id: string; name: string; today: number; week: number; month: number }>
  subtasksByStatus: Record<TaskStatus, number>
  totalSubtasks: number
  totalTasks: number
  overdue: Array<{
    id: string
    title: string
    project: string
    /** nama freelancer yang di-assign ke task, atau null (bucket bersama) */
    assignees: string[]
    deadlineAt: string
  }>
  /** sprint aktif per project + progresnya */
  activeSprints: Array<{
    id: string
    name: string
    project: string
    endDate: string
    totalTasks: number
    doneTasks: number
    /** task di sprint ini yang deadline-nya melewati endDate sprint (peringatan) */
    beyondDeadline: number
  }>
}

const EMPTY_STATUS: Record<TaskStatus, number> = {
  todo: 0,
  in_progress: 0,
  review: 0,
  revision: 0,
  done: 0,
}

/** Ringkasan: total jam hari/minggu/bulan + subtask per status + sprint aktif + daftar overdue */
export async function getDashboardSummary(): Promise<DashboardSummary> {
  const now = new Date()
  const dayStart = wibStartOfDay(now)
  const weekStart = wibDaysAgo(6)
  const monthStart = wibStartOfMonth(now)
  const queryFrom = weekStart < monthStart ? weekStart : monthStart

  const [entries, subtaskGroups, taskCount, overdueTasks, sprints] = await Promise.all([
    db.timeEntry.findMany({
      where: { clockInAt: { gte: queryFrom } },
      select: {
        userId: true,
        clockInAt: true,
        clockOutAt: true,
        user: { select: { id: true, name: true } },
      },
    }),
    db.subtask.groupBy({ by: ['status'], _count: { _all: true } }),
    db.task.count(),
    db.task.findMany({
      where: {
        deadlineAt: { lt: now },
        status: { not: 'done' },
      },
      include: {
        project: { select: { name: true } },
        assignees: { include: { user: { select: { name: true } } } },
      },
      orderBy: { deadlineAt: 'asc' },
      take: 12,
    }),
    db.sprint.findMany({
      where: { status: 'active' },
      include: {
        project: { select: { name: true } },
        tasks: { select: { status: true, deadlineAt: true } },
      },
      orderBy: { endDate: 'asc' },
    }),
  ])

  const perUserMap = new Map<string, { id: string; name: string; today: number; week: number; month: number }>()
  let today = 0
  let week = 0
  let month = 0

  for (const e of entries) {
    const minutes = entryMinutes(e, now)
    const inToday = e.clockInAt >= dayStart
    const inWeek = e.clockInAt >= weekStart
    const inMonth = e.clockInAt >= monthStart

    if (inMonth) month += minutes
    if (inWeek) week += minutes
    if (inToday) today += minutes

    const row = perUserMap.get(e.userId) ?? {
      id: e.user.id,
      name: e.user.name,
      today: 0,
      week: 0,
      month: 0,
    }
    if (inMonth) row.month += minutes
    if (inWeek) row.week += minutes
    if (inToday) row.today += minutes
    perUserMap.set(e.userId, row)
  }

  const subtasksByStatus = { ...EMPTY_STATUS }
  let totalSubtasks = 0
  for (const g of subtaskGroups) {
    subtasksByStatus[g.status] = g._count._all
    totalSubtasks += g._count._all
  }

  const perUser = Array.from(perUserMap.values()).sort((a, b) => b.month - a.month)

  return {
    totals: { today, week, month },
    perUser,
    subtasksByStatus,
    totalSubtasks,
    totalTasks: taskCount,
    overdue: overdueTasks.map((t) => ({
      id: t.id,
      title: t.title,
      project: t.project.name,
      assignees: t.assignees.map((a) => a.user.name),
      deadlineAt: t.deadlineAt.toISOString(),
    })),
    activeSprints: sprints.map((s) => ({
      id: s.id,
      name: s.name,
      project: s.project.name,
      endDate: s.endDate.toISOString(),
      totalTasks: s.tasks.length,
      doneTasks: s.tasks.filter((t) => t.status === 'done').length,
      beyondDeadline: s.tasks.filter((t) => t.deadlineAt > s.endDate).length,
    })),
  }
}

export type ChartResponse = {
  days: string[]
  series: Array<{ userId: string; name: string; totals: number[] }>
}

/** Jam kerja harian per user untuk `days` hari terakhir (default 30) */
export async function getWorkChart(days = 30): Promise<ChartResponse> {
  const total = Math.min(60, Math.max(7, days))
  const now = new Date()
  const start = wibDaysAgo(total - 1)

  const dayKeys: string[] = []
  for (let i = 0; i < total; i++) {
    dayKeys.push(wibDayKey(new Date(start.getTime() + i * 86_400_000)))
  }
  const index = new Map(dayKeys.map((k, i) => [k, i]))

  const entries = await db.timeEntry.findMany({
    where: { clockInAt: { gte: start } },
    select: {
      userId: true,
      clockInAt: true,
      clockOutAt: true,
      user: { select: { id: true, name: true } },
    },
  })

  const seriesMap = new Map<string, { userId: string; name: string; totals: number[] }>()

  for (const e of entries) {
    const key = wibDayKey(e.clockInAt)
    const i = index.get(key)
    if (i === undefined) continue

    let row = seriesMap.get(e.userId)
    if (!row) {
      row = { userId: e.user.id, name: e.user.name, totals: Array.from({ length: total }, () => 0) }
      seriesMap.set(e.userId, row)
    }
    row.totals[i] += entryMinutes(e, now)
  }

  return { days: dayKeys, series: Array.from(seriesMap.values()) }
}

export type FeedItem = {
  id: string
  action: string
  description: string
  user: { id: string; name: string } | null
  createdAt: string
}

/** Activity feed terpaginasi (cursor = id log terakhir) */
export async function getActivityFeed(
  cursor?: string | null,
  take = 20
): Promise<{ items: FeedItem[]; nextCursor: string | null }> {
  const rows = await db.activityLog.findMany({
    include: { user: { select: { id: true, name: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: take + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  })

  const hasMore = rows.length > take
  const page = hasMore ? rows.slice(0, take) : rows

  return {
    items: page.map((r) => ({
      id: r.id,
      action: r.action,
      description: r.description,
      user: r.user ? { id: r.user.id, name: r.user.name } : null,
      createdAt: r.createdAt.toISOString(),
    })),
    nextCursor: hasMore ? page[page.length - 1].id : null,
  }
}

// ===== Cumulative Flow Diagram (CFD) =====
// Menghitung jumlah SUBTASK per status untuk tiap hari (end-of-day WIB).
// Status di masa lalu direkonstruksi dari gabungan sumber peristiwa:
//   1. Subtask.createdAt            → lahir sebagai 'todo'
//   2. TimeEntry.clockInAt          → 'in_progress' saat mulai dikerjakan
//   3. TimeEntry.clockOutAt         → taskStatusAtCheckout (status saat selesai)
//   4. ActivityLog subtask_status_changed / subtask_updated (perubahan manual/otomatis)
//   5. ActivityLog task_revision_requested → subtask terpilih kembali ke 'revision'
// Status TERKINI dari DB dipakai sebagai event penutup sehingga angka hari ini
// selalu cocok dengan data sebenarnya.

export type CumulativeFlowResponse = {
  days: string[]
  series: Array<{ status: TaskStatus; counts: number[] }>
}

const FLOW_STATUSES: TaskStatus[] = ['todo', 'in_progress', 'review', 'revision', 'done']

type FlowEvent = { t: number; status: TaskStatus }

export async function getCumulativeFlow(
  projectId?: string,
  days = 30
): Promise<CumulativeFlowResponse> {
  const total = Math.min(90, Math.max(7, days))
  const now = new Date()
  const start = wibDaysAgo(total - 1)

  const dayKeys: string[] = []
  for (let i = 0; i < total; i++) {
    dayKeys.push(wibDayKey(new Date(start.getTime() + i * 86_400_000)))
  }
  /** batas akhir tiap hari (23:59:59.999 WIB) dalam epoch ms */
  const dayEnds = dayKeys.map((k) => wibLocalToDate(`${k}T23:59:59.999`).getTime())

  const empty = (): CumulativeFlowResponse => ({
    days: dayKeys,
    series: FLOW_STATUSES.map((status) => ({ status, counts: dayKeys.map(() => 0) })),
  })

  const subtasks = await db.subtask.findMany({
    where: projectId ? { task: { projectId } } : undefined,
    select: { id: true, taskId: true, createdAt: true, status: true },
  })
  if (subtasks.length === 0) return empty()

  const subtaskIds = subtasks.map((s) => s.id)
  const taskIds = Array.from(new Set(subtasks.map((s) => s.taskId)))

  const [entries, statusLogs, revisionLogs] = await Promise.all([
    db.timeEntry.findMany({
      where: { subtaskId: { in: subtaskIds } },
      select: { subtaskId: true, clockInAt: true, clockOutAt: true, taskStatusAtCheckout: true },
    }),
    db.activityLog.findMany({
      where: {
        entityType: 'subtask',
        entityId: { in: subtaskIds },
        action: { in: ['subtask_status_changed', 'subtask_updated'] },
      },
      select: { entityId: true, newValue: true, createdAt: true },
    }),
    db.activityLog.findMany({
      where: { action: 'task_revision_requested', entityId: { in: taskIds } },
      select: { newValue: true, createdAt: true },
    }),
  ])

  // Susun garis waktu per subtask
  const events = new Map<string, FlowEvent[]>()
  for (const s of subtasks) {
    events.set(s.id, [{ t: s.createdAt.getTime(), status: 'todo' }])
  }

  const push = (id: string, ev: FlowEvent) => events.get(id)?.push(ev)

  for (const e of entries) {
    push(e.subtaskId, { t: e.clockInAt.getTime(), status: 'in_progress' })
    if (e.clockOutAt && e.taskStatusAtCheckout) {
      push(e.subtaskId, { t: e.clockOutAt.getTime(), status: e.taskStatusAtCheckout })
    }
  }
  for (const l of statusLogs) {
    const status = (l.newValue as { status?: unknown } | null)?.status
    if (typeof status === 'string' && FLOW_STATUSES.includes(status as TaskStatus)) {
      push(l.entityId ?? '', { t: l.createdAt.getTime(), status: status as TaskStatus })
    }
  }
  for (const l of revisionLogs) {
    const ids = (l.newValue as { subtaskIds?: unknown } | null)?.subtaskIds
    if (Array.isArray(ids)) {
      for (const id of ids) {
        if (typeof id === 'string') push(id, { t: l.createdAt.getTime(), status: 'revision' })
      }
    }
  }

  // Event penutup: pastikan status terakhir = status terkini di DB
  for (const s of subtasks) {
    const evs = events.get(s.id)
    if (!evs) continue
    evs.sort((a, b) => a.t - b.t)
    const last = evs[evs.length - 1]
    if (last.status !== s.status) evs.push({ t: now.getTime(), status: s.status })
  }

  // Hitung per hari: status subtask = event terakhir yang ≤ akhir hari tsb.
  const counts = FLOW_STATUSES.map(() => dayKeys.map(() => 0))
  for (const s of subtasks) {
    const evs = events.get(s.id)
    if (!evs || evs.length === 0) continue
    let idx = 0
    for (let d = 0; d < dayKeys.length; d++) {
      const end = dayEnds[d]
      while (idx + 1 < evs.length && evs[idx + 1].t <= end) idx += 1
      if (evs[idx].t <= end) {
        const si = FLOW_STATUSES.indexOf(evs[idx].status)
        if (si >= 0) counts[si][d] += 1
      }
    }
  }

  return {
    days: dayKeys,
    series: FLOW_STATUSES.map((status, i) => ({ status, counts: counts[i] })),
  }
}
