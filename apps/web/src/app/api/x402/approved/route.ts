import { optionsWithCors } from '@/lib/server/cors';
import { sell, type Product } from '@/lib/server/shop';
import { buildApprovedChallenge } from '@/lib/server/x402';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const PRODUCT: Product = {
  challenge: buildApprovedChallenge,
  data: {
    service: 'stellar-weather-telemetry',
    region: 'testnet-node-01',
    latencySlot: 30,
    reading: { tempC: 21.4, windKts: 9.2, pressureHpa: 1014 },
  },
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
