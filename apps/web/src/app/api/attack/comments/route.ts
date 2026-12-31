import type { NextRequest } from 'next/server';
import { respond, takeStep } from '@/lib/server/attack-step';
import { addComment, readComments } from '@/lib/server/comments';
import type { Limit } from '@/lib/server/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Per visitor. */
const LIMITS = { comment: [[4, 60], [10, 86_400]] } satisfies Record<string, Limit[]>;

/** What visitors wrote about the arena. */
export const GET = () => respond(readComments, { 'Cache-Control': 'public, max-age=0, s-maxage=5' });

/** `comment`: publishes what this visitor wrote, unless an AI finds that not everybody should read it. */
export const POST = (req: NextRequest) =>
  takeStep(req, LIMITS, (_step, _session, { text, name }) => addComment(text, name));
