import { NextResponse } from 'next/server';
import { reason } from '@/lib/format';
import { ArenaError, arenaStatus } from '@/lib/server/arena';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Whose money is at stake in the arena, how much of it, and how often somebody tried to take it. */
export async function GET() {
  try {
    return NextResponse.json(await arenaStatus(), {
      headers: { 'Cache-Control': 'public, max-age=5, s-maxage=15' },
    });
  } catch (err) {
    const status = err instanceof ArenaError ? err.status : 502;
    return NextResponse.json({ error: reason(err) }, { status });
  }
}
