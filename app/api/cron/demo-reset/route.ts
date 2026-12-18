import { NextResponse } from 'next/server'
import { resetDemoData } from '@/lib/demo-data'
import { isDemoMode } from '@/lib/demo-mode'

export const dynamic = 'force-dynamic'

// Triggered daily by Vercel Cron (see vercel.json). Vercel sends Authorization: Bearer <CRON_SECRET>.
export async function GET(request: Request) {
  if (!isDemoMode()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const result = await resetDemoData()
    return NextResponse.json({ ok: true, ...result })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    console.error('Demo reset failed:', message)
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}
