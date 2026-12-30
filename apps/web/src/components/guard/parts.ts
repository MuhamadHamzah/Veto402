/** One part of Intel's proof, a TDX quote of version 4. */
export interface Part {
  title: string;
  /** What it says, in a few words. */
  meaning: string;
  /** What somebody changes who changes these bytes, as the object of a sentence. */
  object: string;
  from: number;
  to: number;
  /** How many bytes a row shows. */
  columns: number;
  rgb: string;
}

const CERTIFICATE_END = '-----END CERTIFICATE-----\n';

export const fromHex = (hex: string) =>
  Uint8Array.from(hex.match(/../g)!, (byte) => parseInt(byte, 16));

/**
 * The parts in the order in which the contract follows them, starting from Intel. Left out are some
 * lengths, and Intel's root certificate at the end, because the contract has that key built in.
 */
export function partsOf(quote: Uint8Array): Part[] {
  const text = new TextDecoder('latin1').decode(quote);
  const certificates = text.indexOf('-----BEGIN CERTIFICATE-----');
  const chip = text.indexOf(CERTIFICATE_END) + CERTIFICATE_END.length;
  const platform = text.indexOf(CERTIFICATE_END, chip) + CERTIFICATE_END.length;
  return [
    {
      title: 'Intel’s certificates',
      meaning: 'Intel vouches for the chip',
      object: 'Intel’s certificates',
      ...{ from: certificates, to: platform, columns: 112, rgb: '150 166 158' },
    },
    {
      title: 'The chip’s signatures',
      meaning: 'It signed everything below',
      object: 'the signatures of the chip',
      ...{ from: 636, to: certificates, columns: 78, rgb: '232 237 235' },
    },
    {
      title: 'The machine and its system',
      meaning: 'Settings, firmware and kernel',
      object: 'the machine or its system',
      ...{ from: 0, to: 520, columns: 65, rgb: '56 189 248' },
    },
    {
      title: 'The program',
      meaning: 'A fingerprint of all that it started',
      object: 'the program',
      ...{ from: 520, to: 568, columns: 48, rgb: '167 139 250' },
    },
    {
      title: 'The key of the guard',
      meaning: 'A fingerprint of the key and its date',
      object: 'the key of the guard',
      ...{ from: 568, to: 632, columns: 64, rgb: '48 209 88' },
    },
  ];
}
