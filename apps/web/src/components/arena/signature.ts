type Point = readonly [x: number, y: number];

const LOOPS = 8;
/** Per loop. Enough for a smooth curve. */
const STEPS = 14;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** A curve through all points, as part of an SVG path. */
function smooth(points: Point[]): string {
  const write = (...values: number[]) => values.map((value) => value.toFixed(1)).join(' ');
  const curves = points.slice(1).map((to, i) => {
    const from = points[i]!;
    const before = points[i - 1] ?? from;
    const after = points[i + 2] ?? to;
    return `C${write(from[0] + (to[0] - before[0]) / 6, from[1] + (to[1] - before[1]) / 6)} ${write(
      to[0] - (after[0] - from[0]) / 6,
      to[1] - (after[1] - from[1]) / 6
    )} ${write(...to)}`;
  });
  return `M${write(...points[0]!)}${curves.join('')}`;
}

/**
 * What the signature for a wallet looks like, in a box of 220 by 58: a pen that swings up and down
 * while it moves to the right. The letters of the address decide how high and how wide.
 */
export function signatureOf(address: string): string {
  const roll = (i: number) => LETTERS.indexOf(address[(i % (address.length - 2)) + 2]!) / LETTERS.length;
  const height = (loop: number) => {
    if (loop === 0) return 36; // The capital letter
    const isTall = roll(3 * loop) > 0.62;
    return isTall ? 22 + 8 * roll(loop) : 6 + 7 * roll(loop + 9);
  };
  const points = Array.from({ length: LOOPS * STEPS + 1 }, (_, i): Point => {
    const loop = Math.floor(i / STEPS);
    const part = (i % STEPS) / STEPS;
    const ease = (1 - Math.cos(Math.PI * part)) / 2;
    const swing = 2 * Math.PI * part;
    const width = 5 + 5 * roll(loop + 2);
    const top = height(loop) * (1 - ease) + height(loop + 1) * ease;
    return [
      10 + (168 * i) / (LOOPS * STEPS) + width * Math.sin(swing - 0.6),
      47 - (top * (1 - Math.cos(swing))) / 2,
    ];
  });
  return smooth([...points, [206, 40]]);
}
