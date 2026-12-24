'use client';

const BRANCHES = [
  { id: 'cb-p1', x: 145, color: '#38bdf8', dur: '3.0s', begin: '0s', d: 'M 580 14 C 580 76, 145 48, 145 148' },
  { id: 'cb-p2', x: 435, color: '#30d158', dur: '2.5s', begin: '0.5s', d: 'M 580 14 C 580 68, 435 72, 435 148' },
  { id: 'cb-p3', x: 725, color: '#ff9f0a', dur: '2.5s', begin: '1.0s', d: 'M 580 14 C 580 68, 725 72, 725 148' },
  { id: 'cb-p4', x: 1015, color: '#a78bfa', dur: '3.0s', begin: '1.5s', d: 'M 580 14 C 580 76, 1015 48, 1015 148' },
] as const;

export function CircuitBridge() {
  return (
    <div
      className="relative mx-auto -mb-px w-full max-w-[1160px] overflow-hidden px-4 sm:px-6"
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

        {/* 4 curved branching traces landing straight on the 4 mini machines in Page 2 */}
        {BRANCHES.map((b) => (
          <g key={`trace-${b.id}`}>
            <use href={`#${b.id}`} stroke={b.color} strokeOpacity="0.24" strokeWidth="1.6" />
            <use
              href={`#${b.id}`}
              stroke="#30d158"
              strokeOpacity="0.55"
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

        {/* Destination terminal pins aligned 1:1 with the 4 stage machines below */}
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

        {/* Animated glowing orbs traveling from the main machine into all 4 stage machines */}
        {BRANCHES.map((b) => (
          <circle key={`orb-${b.id}`} r="4" fill="#30d158" filter="url(#cb-orb-glow)">
            <animateMotion dur={b.dur} begin={b.begin} repeatCount="indefinite">
              <mpath href={`#${b.id}`} />
            </animateMotion>
          </circle>
        ))}
      </svg>
    </div>
  );
}
