const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const MUXED_CONTRACT_VERSION = 22 << 3; // "W..." in SEP-23

function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i += 1) crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
  }
  return crc & 0xffff;
}

/**
 * Deposit address (W...) of a sub-budget. It follows from the vault address and the number, so
 * the page can show it without loading the Stellar SDK or waiting for the network.
 */
export function subBudgetAddress(contractId: string, subId: bigint): string {
  let bits = 0n;
  for (const char of contractId) bits = (bits << 5n) | BigInt(ALPHABET.indexOf(char));
  const decoded = new Uint8Array(35);
  for (let i = 34; i >= 0; i -= 1, bits >>= 8n) decoded[i] = Number(bits & 0xffn);

  const out = new Uint8Array(43);
  out[0] = MUXED_CONTRACT_VERSION;
  out.set(decoded.subarray(1, 33), 1);
  new DataView(out.buffer).setBigUint64(33, subId);
  new DataView(out.buffer).setUint16(41, crc16(out.subarray(0, 41)), true);

  let text = '';
  let buffer = 0;
  let size = 0;
  for (const byte of out) {
    buffer = ((buffer << 8) | byte) & 0xffff;
    size += 8;
    while (size >= 5) {
      size -= 5;
      text += ALPHABET[(buffer >> size) & 31];
    }
  }
  return size > 0 ? text + ALPHABET[(buffer << (5 - size)) & 31] : text;
}
