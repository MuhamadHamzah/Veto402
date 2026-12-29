import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Where the seeds and the notes of the guard are kept. */
export const homeFolder = () => process.env.VETO402_HOME ?? join(homedir(), '.veto402');

/** Reads a secret seed from the environment or `~/.veto402`, creating the file on first use. */
export function loadSeed(name: string, fromEnv: string | undefined): string {
  if (fromEnv) return fromEnv;
  const dir = homeFolder();
  const file = join(dir, name);
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (saved) return saved;
  } catch {
    // First run: create it below.
  }
  const seed = randomBytes(32).toString('hex');
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, seed, { mode: 0o600 });
  } catch (err) {
    process.stderr.write(
      `[veto402-mcp] could not save ${name}, so its keys last for one session: ${err instanceof Error ? err.message : String(err)}\n`
    );
  }
  return seed;
}
