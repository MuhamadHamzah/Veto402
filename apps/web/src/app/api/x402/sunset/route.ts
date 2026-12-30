import { optionsWithCors } from '@/lib/server/cors';
import { sell, type Product } from '@/lib/server/shop';
import { buildOtherChallenge } from '@/lib/server/x402';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Are these weather data? The AI guard is not sure, so it asks the owner. */
const PRODUCT: Product = {
  challenge: (origin) => buildOtherChallenge('sunset', origin),
  data: { service: 'demo-sunset', sunrise: '05:44', sunset: '18:12', note: 'Made up for this demo' },
};

export async function OPTIONS() {
  return optionsWithCors();
}

export async function GET(req: NextRequest) {
  return sell(req, PRODUCT);
}

export async function POST(req: NextRequest) {
  return sell(req, PRODUCT);
}
