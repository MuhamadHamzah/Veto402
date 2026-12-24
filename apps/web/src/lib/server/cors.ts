import 'server-only';
import { NextResponse } from 'next/server';

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'PAYMENT-SIGNATURE, Authorization, Content-Type, X-Veto-Session',
  'Access-Control-Expose-Headers':
    'PAYMENT-REQUIRED, PAYMENT-RESPONSE, WWW-Authenticate, Payment-Receipt',
};

export function mergeCorsHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value);
  }
  return headers;
}

export function jsonWithCors(
  body: unknown,
  init: ResponseInit = {}
): NextResponse {
  return NextResponse.json(body, {
    ...init,
    headers: mergeCorsHeaders(init.headers),
  });
}

export function optionsWithCors(): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: mergeCorsHeaders(),
  });
}
