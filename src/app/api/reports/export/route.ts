// GET /api/reports/export?from=&to=&userIds=&format=xlsx|pdf (atau year=&month=) — unduh rekap (admin)
import { NextResponse } from 'next/server'
import { requireApiUser } from '@/lib/auth'
import { getReportSummary, resolveReportPeriod } from '@/lib/reports'
import { buildReportXlsx } from '@/lib/export-xlsx'
import { buildReportHtml, buildReportPdf } from '@/lib/export-pdf'
import { exportQuerySchema } from '@/lib/validators'

export async function GET(req: Request) {
  const { error } = await requireApiUser(['admin'])
  if (error) return error

  const sp = new URL(req.url).searchParams
  const parsed = exportQuerySchema.safeParse({
    year: sp.get('year') ?? undefined,
    month: sp.get('month') ?? undefined,
    from: sp.get('from') ?? undefined,
    to: sp.get('to') ?? undefined,
    userIds: sp.get('userIds') ?? undefined,
    format: sp.get('format'),
  })
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? 'Parameter tidak valid' },
      { status: 400 }
    )
  }

  const { userIds, format } = parsed.data
  const ids = userIds
    ? userIds
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : []

  const period = resolveReportPeriod(parsed.data)
  const report = await getReportSummary(period, ids)
  const slug = period.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const filename = `kuro-rekap-${slug}.${format}`

  try {
    if (format === 'xlsx') {
      const buf = await buildReportXlsx(report)
      return new NextResponse(new Uint8Array(buf), {
        headers: {
          'Content-Type':
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        },
      })
    }

    const html = buildReportHtml(report)
    const pdf = await buildReportPdf(html)
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (e) {
    console.error('[export] gagal membuat file:', e)
    return NextResponse.json(
      { error: 'Gagal membuat file export. Coba lagi atau hubungi administrator.' },
      { status: 500 }
    )
  }
}
