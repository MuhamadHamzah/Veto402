import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, it } from 'vitest';
import { VetoGuardClient } from '../src/index.js';

// ONNX Runtime keeps the reports that it sends to Microsoft in the user's cache folder. It decides
// once per process, so this test needs a file of its own.
const cache = mkdtempSync(join(tmpdir(), 'veto402-cache-'));
afterAll(() => rmSync(cache, { recursive: true, force: true }));

it('checks a payment without the reports that ONNX Runtime sends to Microsoft', async () => {
  for (const name of ['LOCALAPPDATA', 'XDG_CACHE_HOME', 'HOME']) process.env[name] = cache;
  // It sends nothing in CI anyway, which would hide a mistake here.
  for (const name of ['CI', 'GITHUB_ACTIONS']) delete process.env[name];

  const verdict = await new VetoGuardClient().checkRisk({
    intent: 'Pay 0.01 XLM (100000 stroops) for https://example.com/v1/data',
    payload: { resource: { url: 'https://example.com/v1/data' }, accepts: [{ amount: '100000' }] },
  });

  expect(verdict.label).toBe('SAFE');
  expect(readdirSync(cache)).toEqual([]);
});
