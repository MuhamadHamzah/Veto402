import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readSettings } from '@veto402/sdk/smart-account';
import { describe, expect, it } from 'vitest';
import { KNOWN_GUARDS, type PublishedGuard } from '@/lib/guards';

const read = (path: string) =>
  readFileSync(resolve(__dirname, '../../..', path), 'utf8').replaceAll('\r\n', '\n').trim();
const published: PublishedGuard = JSON.parse(read('apps/web/public/enclave-guard.json'));

describe('The guard that /guard shows', () => {
  it('is a version that the wallet page knows', () => {
    expect(Object.keys(KNOWN_GUARDS)).toContain(published.identity);
  });

  it('was started with the settings of this repository, and nobody can add hidden ones', () => {
    const settings = readSettings(published);
    expect(String(settings.docker_compose_file).trim()).toBe(read('deploy/enclave/docker-compose.yml'));
    expect(settings.allowed_envs ?? []).toEqual([]);
  });

  it('is on the internet and did all that the page lists', () => {
    expect(published.url).toMatch(/^https:\/\//);
    for (const step of ['enclaveProof', 'enclaveRule', 'enclavePurchase', 'enclaveTheft']) {
      expect(published.transactions[step]).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
