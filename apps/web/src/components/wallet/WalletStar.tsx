const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const RADIUS = 23;

/**
 * The outline of a star. `radii` lead from the tip of an arm to the middle between two arms; the
 * other half of each arm mirrors them. `turn` is a part of the way to the next arm.
 */
function outline(arms: number, radii: number[], { curved = false, turn = 0 } = {}): string {
  const perArm = 2 * (radii.length - 1);
  const points = Array.from({ length: arms * perArm }, (_, i) => {
    const step = i % perArm;
    const radius = RADIUS * radii[Math.min(step, perArm - step)]!;
    const angle = (2 * Math.PI * (i / perArm + turn)) / arms;
    return [radius * Math.sin(angle), -radius * Math.cos(angle)] as const;
  });
  const write = ([x, y]: readonly [number, number]) => `${x.toFixed(2)} ${y.toFixed(2)}`;
  if (!curved) return `M${points.map(write).join('L')}Z`;
  // Curves from the middle of one edge to the middle of the next, bent towards the corner between.
  const middles = points.map(([x, y], i) => {
    const [nextX, nextY] = points[(i + 1) % points.length]!;
    return write([(x + nextX) / 2, (y + nextY) / 2]);
  });
  return `M${middles.at(-1)}${points.map((point, i) => `Q${write(point)} ${middles[i]}`).join('')}Z`;
}

/** Addresses are random, so their letters can choose the shape and the colors. */
function design(address: string) {
  let next = 2; // The first two letters only say that this is a contract.
  const roll = () => LETTERS.indexOf(address[next++]!) / LETTERS.length;
  const between = (low: number, high: number) => low + roll() * (high - low);
  const pick = <T,>(options: T[]): T => options[Math.floor(roll() * options.length)]!;

  const arms = pick([5, 6, 7, 8, 9]);
  const notch = between(0.32, 0.52);
  const shoulder = between(0.5, 0.95);
  const hue = 360 * roll();
  return {
    behind: outline(arms, [pick([0.3, 0.65, 0.82, 1]), 0.3], { turn: 0.5 }),
    front: outline(arms, pick([[1, notch, shoulder], [1, shoulder, notch]]), {
      curved: pick([false, false, true]),
    }),
    core: outline(arms, [between(0.24, 0.38), between(0.2, 0.38)], { curved: pick([false, true]) }),
    dot: between(1.6, 3),
    colors: [`oklch(0.92 0.14 ${hue})`, `oklch(0.67 0.19 ${hue + pick([35, 50, 70, -40])})`],
  };
}

/** A picture that belongs to one wallet, so that its owner recognizes it. */
export function WalletStar({ address, className }: { address: string; className?: string }) {
  const { behind, front, core, dot, colors } = design(address);
  const fill = `star-${address}`;
  return (
    <svg viewBox="-24 -24 48 48" className={className} role="img" aria-label="Star of this wallet">
      <title>The star of this wallet. Its address decides the shape.</title>
      <linearGradient id={fill} gradientUnits="userSpaceOnUse" x1="-14" y1="-18" x2="14" y2="18">
        {colors.map((color, i) => (
          <stop key={i} offset={i} style={{ stopColor: color }} />
        ))}
      </linearGradient>
      <g fill={`url(#${fill})`}>
        <path d={behind} fillOpacity={0.42} />
        <path d={front} />
        <path d={core} className="fill-panel" fillOpacity={0.86} />
        <circle r={dot} />
      </g>
    </svg>
  );
}
