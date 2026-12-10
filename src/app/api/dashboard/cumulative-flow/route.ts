// GET /api/dashboard/cumulative-flow?projectId=&days=30 — jumlah subtask per status
// per hari (cumulative flow), admin/PM saja, filter per project opsional.
import { NextResponse } from 'next/server'
import { requireApiUser } from '@/lib/auth'
import { ADMIN_ROLES } from '@/lib/roles'
import { getCumulativeFlow } from '@/lib/dashboard'

export async function GET(req: Request) {
  const { error } = await requireApiUser(ADMIN_ROLES)
  if (error) return error

  const sp = new URL(req.url).searchParams
  const rawProject = sp.get('projectId')
  const projectId = rawProject && rawProject !== 'all' ? rawProject : undefined

  const rawDays = sp.get('days')
  const parsedDays = rawDays ? Number(rawDays) : 30
  const days = Number.isFinite(parsedDays) ? parsedDays : 30

  const flow = await getCumulativeFlow(projectId, days)
  return NextResponse.json(flow)
}
