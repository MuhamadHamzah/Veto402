'use client';

// x positions match the centres of the three layer cards below
const BRANCHES = [
  { id: 'cb-p1', x: 188, color: '#30d158', dur: '2.8s', begin: '0s', d: 'M 580 14 C 580 82, 188 44, 188 148' },
  { id: 'cb-p2', x: 580, color: '#38bdf8', dur: '2.2s', begin: '0.6s', d: 'M 580 14 L 580 148' },
  { id: 'cb-p3', x: 972, color: '#a78bfa', dur: '2.8s', begin: '1.2s', d: 'M 580 14 C 580 82, 972 44, 972 148' },
] as const;

/**
 * The connection on smaller screens, where the parts stand below each other: a line that crosses the
 * gap above a card and ends on its border. The card must be positioned.
 */
export function Wire({
  gap,
  color,
  from = color,
  className = 'left-1/2',
}: {
  gap: string;
  color: string;
  from?: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute bottom-full -ml-px w-0.5 lg:hidden ${className}`}
      style={{ height: `calc(${gap} + 2px)`, background: `linear-gradient(${from}, ${color})` }}
    >
      <span
        className="absolute -bottom-1 -left-[3px] h-2 w-2 rounded-full border-2 bg-canvas"
        style={{ borderColor: color }}
      />
    </span>
  );
}

export function CircuitBridge() {
  return (
    <div
      className="relative mx-auto -mb-px hidden w-full max-w-[1240px] overflow-hidden px-6 lg:block"
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 1160 150"
        fill="none"
        className="block h-[96px] w-full sm:h-[136px]"
        preserveAspectRatio="none"
      >
        <defs>
          <filter id="cb-orb-glow" x="-100%" y="-100%" width="300%" height="300%">
            <feGaussianBlur stdDeviation="3.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          {BRANCHES.map((b) => (
            <path key={b.id} id={b.id} d={b.d} />
          ))}
        </defs>

        {/* Upper stem meeting the vertical line under the centered 3D machine */}
        <line x1="580" y1="0" x2="580" y2="14" stroke="#30d158" strokeWidth="2" />

        {/* Branching traces landing on the three layer cards */}
        {BRANCHES.map((b) => (
          <g key={`trace-${b.id}`}>
            <use href={`#${b.id}`} stroke={b.color} strokeOpacity="0.24" strokeWidth="1.6" />
            <use
              href={`#${b.id}`}
              stroke={b.color}
              strokeOpacity="0.6"
              strokeWidth="1.4"
              className="veto-circuit-dash"
            />
          </g>
        ))}

        {/* Source origin node directly under the centered 3D machine */}
        <circle cx="580" cy="14" r="5" fill="#000" stroke="#30d158" strokeWidth="1.8" />
        <circle
          cx="580"
          cy="14"
          r="2.4"
          fill="#30d158"
          filter="url(#cb-orb-glow)"
          className="veto-pulse-soft"
        />

        {/* Destination terminal pins aligned 1:1 with the layer cards below */}
        {BRANCHES.map((b) => (
          <g key={`end-${b.id}`}>
            <line
              x1={b.x}
              y1="142"
              x2={b.x}
              y2="150"
              stroke={b.color}
              strokeOpacity="0.7"
              strokeWidth="2"
            />
            <circle
              cx={b.x}
              cy="142"
              r="3.8"
              fill="#0b0b0c"
              stroke={b.color}
              strokeWidth="1.6"
            />
            <circle
              cx={b.x}
              cy="142"
              r="1.8"
              fill={b.color}
              filter="url(#cb-orb-glow)"
              className="veto-pulse-soft"
            />
          </g>
        ))}

        {/* Animated glowing orbs traveling from the main machine into the layer cards */}
        {BRANCHES.map((b) => (
          <circle key={`orb-${b.id}`} r="4" fill={b.color} filter="url(#cb-orb-glow)">
            <animateMotion dur={b.dur} begin={b.begin} repeatCount="indefinite">
              <mpath href={`#${b.id}`} />
            </animateMotion>
          </circle>
        ))}
      </svg>
    </div>
  );
}
