'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Box,
  Glow,
  Plate,
  Press,
  Signal,
  curve,
  path,
  type Vec3,
} from 'react-isokit';
import 'react-isokit/styles.css';

type Run = 'idle' | 'clean' | 'threat';
type Stage = 'ready' | 'sending' | 'scoring' | 'settled' | 'vetoed';

const BASE = { x: 0, y: 0, z: 0, w: 236, d: 92, h: 6 };
const SERVER = { x: 10, y: 22, z: 6, w: 38, d: 42, h: 54 };
const CHIP_PCB = { x: 92, y: 22, z: 6, w: 54, d: 42, h: 4 };
const CHIP_DIE = { x: 104, y: 30, z: 10, w: 30, d: 26, h: 8 };
const SHUTTER = { x: 100, y: 62, z: 10, w: 38, d: 3, h: 14 };
const VAULT = { x: 186, y: 18, z: 6, w: 42, d: 50, h: 48 };
const KEY_CLEAN = { x: 46, y: 76, z: 6, w: 56, d: 12, h: 4 };
const KEY_THREAT = { x: 112, y: 76, z: 6, w: 62, d: 12, h: 4 };

const CABLE_A = curve(
  [SERVER.x + SERVER.w, SERVER.y + 21, 22],
  [SERVER.x + SERVER.w + 14, SERVER.y + 21, 7],
  [CHIP_PCB.x - 14, CHIP_PCB.y + 21, 7],
  [CHIP_PCB.x, CHIP_PCB.y + 21, 8],
  36,
) as Vec3[];
const CABLE_B = curve(
  [CHIP_PCB.x + CHIP_PCB.w, CHIP_PCB.y + 21, 8],
  [CHIP_PCB.x + CHIP_PCB.w + 14, CHIP_PCB.y + 21, 7],
  [VAULT.x - 14, VAULT.y + 25, 7],
  [VAULT.x, VAULT.y + 25, 24],
  36,
) as Vec3[];

const READOUT: Record<Stage, string> = {
  ready: 'initializing · auto-demo',
  sending: 'x402 402 PAYMENT-REQUIRED · intent hashed',
  scoring: 'ONNX INT8 · 8.3 ms · scoring payload',
  settled: 'SAFE · ML-DSA-44 co-sig · settled 200',
  vetoed: 'INDIRECT_X402_INJECTION · co-sig withheld',
};

const AUTOPLAY_MS = 4600;
const MANUAL_PAUSE_MS = 9000;

export function IsoPipelinePlate() {
  const [run, setRun] = useState<Run>('idle');
  const [stage, setStage] = useState<Stage>('ready');
  const [tick, setTick] = useState(0);
  const timers = useRef<number[]>([]);
  const manualUntil = useRef(0);

  const start = (kind: 'clean' | 'threat', manual = false) => {
    if (manual) manualUntil.current = Date.now() + MANUAL_PAUSE_MS;
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
    setRun(kind);
    setTick((n) => n + 1);
    setStage('sending');
    timers.current.push(window.setTimeout(() => setStage('scoring'), 700));
    timers.current.push(
      window.setTimeout(
        () => setStage(kind === 'clean' ? 'settled' : 'vetoed'),
        1500,
      ),
    );
  };

  useEffect(() => {
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    let n = 0;
    const tickRun = () => {
      if (document.hidden || Date.now() < manualUntil.current) return;
      start(n % 2 === 0 ? 'clean' : 'threat');
      n += 1;
    };

    const first = window.setTimeout(tickRun, 600);
    const loop = window.setInterval(tickRun, AUTOPLAY_MS);

    return () => {
      window.clearTimeout(first);
      window.clearInterval(loop);
      timers.current.forEach((t) => window.clearTimeout(t));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const vetoed = stage === 'vetoed';
  const settled = stage === 'settled';
  const idle = run === 'idle';
  const cleanActive = run === 'clean';
  const threatActive = run === 'threat';

  return (
    <Plate
      theme="dark"
      fig="Veto402 · system flow"
      name="Agent → Guard → Vault"
      hint={
        idle
          ? 'Auto-running demo'
          : 'Auto-running · click a key to test manually'
      }
      readout={READOUT[stage]}
      fit={[BASE, { ...SERVER, h: SERVER.h + 10 }, VAULT, KEY_CLEAN, KEY_THREAT]}
      aspect={2.2}
      credit={false}
      label="Isometric diagram: an AI agent server sends an x402 request through the VetoGuard ONNX chip to a Soroban post-quantum vault. It runs automatically, alternating between a clean payment that settles and an injected payment vetoed by the chip."
    >
      <Box
        {...BASE}
        r={8}
        top={
          <rect
            className="ik-detail"
            x={6}
            y={6}
            width={BASE.w - 12}
            height={BASE.d - 12}
            rx={5}
          />
        }
      />

      {/* Layer 0 · Agent server rack */}
      <Box
        {...SERVER}
        r={3}
        top={
          <rect
            className="ik-detail"
            x={4}
            y={4}
            width={SERVER.w - 8}
            height={SERVER.d - 8}
            rx={2}
          />
        }
        front={
          <>
            {[0, 1, 2, 3].map((k) => (
              <g key={k}>
                <rect
                  className="ik-detail"
                  x={4}
                  y={5 + k * 11}
                  width={SERVER.w - 8}
                  height={8}
                  rx={1.5}
                />
                <circle
                  className={k === 0 && !idle ? 'ik-dot ik-pulse' : 'ik-fill'}
                  cx={SERVER.w - 8}
                  cy={9 + k * 11}
                  r={1.2}
                />
                <path className="ik-detail" d={`M8 ${9 + k * 11}h12`} />
              </g>
            ))}
          </>
        }
        side={
          <>
            {Array.from({ length: 6 }, (_, k) => (
              <path
                key={k}
                className="ik-detail"
                d={`M${6 + k * 6} 8v${SERVER.h - 16}`}
              />
            ))}
          </>
        }
      />

      {/* Layer 1 · VetoGuard-ONNX chip */}
      <Box
        {...CHIP_PCB}
        r={2}
        top={
          <>
            {Array.from({ length: 9 }, (_, k) => (
              <g key={k}>
                <path className="ik-detail" d={`M${5 + k * 5.5} 0v4`} />
                <path
                  className="ik-detail"
                  d={`M${5 + k * 5.5} ${CHIP_PCB.d - 4}v4`}
                />
              </g>
            ))}
            {Array.from({ length: 7 }, (_, k) => (
              <g key={k}>
                <path className="ik-detail" d={`M0 ${5 + k * 5.2}h4`} />
                <path
                  className="ik-detail"
                  d={`M${CHIP_PCB.w - 4} ${5 + k * 5.2}h4`}
                />
              </g>
            ))}
          </>
        }
      />
      <Glow on={stage === 'scoring'}>
        <Box
          {...CHIP_DIE}
          r={2}
          top={
            <>
              {Array.from({ length: 12 }, (_, k) => (
                <rect
                  key={k}
                  className={
                    stage === 'scoring' ? 'ik-live ik-pulse' : 'ik-detail'
                  }
                  x={3 + (k % 4) * 6.4}
                  y={3 + Math.floor(k / 4) * 6.8}
                  width={4.6}
                  height={5}
                  rx={0.8}
                />
              ))}
            </>
          }
          front={
            <text className="ik-label" x={3} y={6}>
              VETOGUARD
            </text>
          }
        />
      </Glow>
      <Box
        {...SHUTTER}
        z={vetoed ? SHUTTER.z : SHUTTER.z - 12}
        r={1}
        front={
          <path
            className="ik-detail"
            d={`M3 4h${SHUTTER.w - 6}M3 8h${SHUTTER.w - 6}`}
          />
        }
      />

      {/* Layer 3 · Soroban P30 vault */}
      <Box
        {...VAULT}
        r={4}
        top={
          <rect
            className="ik-detail"
            x={5}
            y={5}
            width={VAULT.w - 10}
            height={VAULT.d - 10}
            rx={3}
          />
        }
        front={
          <>
            <circle
              className="ik-face ik-top"
              cx={VAULT.w / 2}
              cy={VAULT.h / 2 - 2}
              r={10}
            />
            <circle
              className="ik-detail"
              cx={VAULT.w / 2}
              cy={VAULT.h / 2 - 2}
              r={6}
            />
            <g transform={`translate(${VAULT.w / 2} ${VAULT.h / 2 - 2})`}>
              <g
                key={`wheel-${tick}`}
                style={{
                  transformBox: 'fill-box',
                  transformOrigin: 'center',
                  animation: settled
                    ? 'vt-turn 900ms var(--ik-ease) both'
                    : undefined,
                }}
              >
                {[-90, 30, 150].map((deg) => {
                  const a = (deg * Math.PI) / 180;
                  return (
                    <path
                      key={deg}
                      className="ik-line"
                      d={`M0 0L${Math.cos(a) * 9} ${Math.sin(a) * 9}`}
                    />
                  );
                })}
              </g>
            </g>
            <rect
              className={settled ? 'ik-face ik-top' : 'ik-face'}
              x={4}
              y={8}
              width={3.4}
              height={8}
              rx={1}
              style={{
                transform: settled ? 'translateX(-1.6px)' : undefined,
                transition: 'transform 300ms',
              }}
            />
            <text className="ik-label" x={6} y={VAULT.h - 6}>
              ML-DSA
            </text>
          </>
        }
        side={
          <path className="ik-detail" d={`M6 ${VAULT.h / 2}h${VAULT.d - 12}`} />
        }
      />

      {/* Conduits and traveling signals */}
      <path className="ik-line" d={path(CABLE_A)} />
      <path className="ik-line" d={path(CABLE_B)} />
      {run !== 'idle' ? (
        <g key={`sig-${tick}`}>
          <Glow>
            <Signal points={CABLE_A} delay={0} duration={620} />
          </Glow>
          {run === 'clean' ? (
            <Glow>
              <Signal points={CABLE_B} delay={1500} duration={620} />
            </Glow>
          ) : null}
        </g>
      ) : null}

      <Press
        label="Run clean x402 payment"
        material="metal"
        onPress={() => start('clean', true)}
        data-hot={cleanActive}
      >
        <g>
          <Box
            {...KEY_CLEAN}
            r={3}
            top={
              <text
                className="ik-label"
                x={5}
                y={8.4}
                style={{ fontSize: 6.5 }}
              >
                CLEAN TX
              </text>
            }
          />
        </g>
      </Press>
      <Press
        label="Inject threat payload"
        material="metal"
        onPress={() => start('threat', true)}
        data-hot={threatActive}
      >
        <g>
          <Box
            {...KEY_THREAT}
            r={3}
            top={
              <text
                className="ik-label"
                x={5}
                y={8.4}
                style={{ fontSize: 6.5 }}
              >
                INJECT THREAT
              </text>
            }
          />
        </g>
      </Press>
    </Plate>
  );
}
