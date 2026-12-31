import { arenaStatus } from '@/lib/server/arena';
import { respond } from '@/lib/server/attack-step';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Whose money is at stake in the arena, how much of it, and how often somebody tried to take it. */
export const GET = () => respond(arenaStatus, { 'Cache-Control': 'public, max-age=5, s-maxage=15' });
