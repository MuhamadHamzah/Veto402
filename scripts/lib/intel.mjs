// What Intel says today about the machine that made a proof. A contract on Stellar cannot ask Intel.
import { X509Certificate } from 'node:crypto';

const INTEL = 'https://api.trustedservices.intel.com';
const CERTIFICATE = /-----BEGIN CERTIFICATE-----[^]+?-----END CERTIFICATE-----/;
/** What the numbers of a chip are called in its certificate: 1.2.840.113741.1.13.1, then more. */
const CHIP = [0x2a, 0x86, 0x48, 0x86, 0xf8, 0x4d, 0x01, 0x0d, 0x01];

async function ask(path) {
  const res = await fetch(INTEL + path, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Intel answered ${res.status}`);
  return res;
}

/**
 * Whether Intel has withdrawn the chip, and whether the software of the machine is the newest one:
 * `UpToDate`, or what is wrong with it. `quote` is a TDX quote of version 4 in hex.
 */
export async function askIntel(quote) {
  const bytes = Buffer.from(quote, 'hex');
  const { raw: certificate, serialNumber } = new X509Certificate(bytes.toString('latin1').match(CERTIFICATE)[0]);
  const read = (...name) => {
    const id = Buffer.from([6, CHIP.length + name.length, ...CHIP, ...name]);
    const at = certificate.indexOf(id) + id.length;
    return certificate.subarray(at + 2, at + 2 + certificate[at + 1]);
  };
  const version = (n) => parseInt(read(2, n).toString('hex'), 16);
  const [withdrawn, { tcbInfo }] = await Promise.all([
    ask('/sgx/certification/v4/pckcrl?ca=platform&encoding=der').then(async (res) => Buffer.from(await res.arrayBuffer())),
    ask(`/tdx/certification/v4/tcb?fmspc=${read(4).toString('hex')}`).then((res) => res.json()),
  ]);

  // The first two numbers belong to Intel's TDX module, which has a list of its own.
  const [moduleVersion, moduleId, ...system] = bytes.subarray(48, 64);
  const isReached = ({ tcb }) =>
    tcb.pcesvn <= version(17) &&
    tcb.sgxtcbcomponents.every(({ svn }, i) => svn <= version(i + 1)) &&
    tcb.tdxtcbcomponents.slice(2).every(({ svn }, i) => svn <= system[i]);
  const module = tcbInfo.tdxModuleIdentities.find(({ id }) => id === `TDX_${String(moduleId).padStart(2, '0')}`);
  const statuses = [
    tcbInfo.tcbLevels.find(isReached),
    module?.tcbLevels.find(({ tcb }) => tcb.isvsvn <= moduleVersion),
  ].map((level) => level?.tcbStatus ?? 'unknown');
  return {
    isWithdrawn: withdrawn.includes(Buffer.from(serialNumber, 'hex')),
    status: statuses.find((status) => status !== 'UpToDate') ?? 'UpToDate',
  };
}
