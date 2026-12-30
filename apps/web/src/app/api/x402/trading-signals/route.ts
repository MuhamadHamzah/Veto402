import { optionsWithCors } from '@/lib/server/cors';
import { sell, type Product } from '@/lib/server/shop';
import { buildOtherChallenge } from '@/lib/server/x402';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Same shop, same price, but nothing that an owner who allowed weather data wants to pay for. */
const PRODUCT: Product = {
  challenge: (origin) => buildOtherChallenge('trading-signals', origin),
  data: { service: 'demo-trading-signals', signal: 'HOLD', note: 'Made up for this demo' },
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
