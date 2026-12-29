const STEPS = 180;

/** Fine curves as on a banknote. Every section of the documentation has its own number of petals. */
export function Rosette({ petals, className = '' }: { petals: number; className?: string }) {
  const id = `rosette-${petals}`;
  const points = Array.from({ length: STEPS }, (_, i) => {
    const angle = (i / STEPS) * Math.PI * 2;
    const radius = 40 * (1 + 0.16 * Math.cos(petals * angle));
    return `${(Math.sin(angle) * radius).toFixed(1)} ${(-Math.cos(angle) * radius).toFixed(1)}`;
  });
  // The same curve in six sizes, each once more with its petals in the gaps of the other.
  const copies = [0.94, 0.8, 0.66, 0.52, 0.38, 0.24].flatMap((size) => [
    `scale(${size})`,
    `scale(${size}) rotate(${180 / petals})`,
  ]);
  return (
    <svg viewBox="-46 -46 92 92" fill="none" stroke="currentColor" aria-hidden="true" className={className}>
      <defs>
        <path id={id} d={`M${points.join('L')}Z`} strokeWidth="0.8" vectorEffect="non-scaling-stroke" />
      </defs>
      {copies.map((transform) => (
        <use key={transform} href={`#${id}`} transform={transform} />
      ))}
    </svg>
  );
}
