// GET /api/reports/summary?from=&to=&userIds=a,b (atau year=&month=) — rekap (admin)
import { NextResponse } from 'next/server'
import { requireApiUser } from '@/lib/auth'
import { getReportSummary, resolveReportPeriod } from '@/lib/reports'
import { reportQuerySchema } from '@/lib/validators'

export async function GET(req: Request) {
  const { error } = await requireApiUser(['admin'])
  if (error) return error

  const sp = new URL(req.url).searchParams
  const parsed = reportQuerySchema.safeParse({
    year: sp.get('year') ?? undefined,
    month: sp.get('month') ?? undefined,
    from: sp.get('from') ?? undefined,
    to: sp.get('to') ?? undefined,
    userIds: sp.get('userIds') ?? undefined,
  })
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Parameter tidak valid' },
      { status: 400 }
    )
  }

  const { userIds } = parsed.data
  const ids = userIds
    ? userIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : []

  const period = resolveReportPeriod(parsed.data)
  const report = await getReportSummary(period, ids)
  return NextResponse.json(report)
}
