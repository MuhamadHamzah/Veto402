'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import type { Gate } from '@/gate/gate';
import { pageBySlug } from '@/lib/pages';
import { LIMITS, stage } from '@/lib/stage';

/** What stands in the ring on this page. */
function wordsOf(path: string): string {
  const page = pageBySlug(path.slice(1));
  return page ? (page.short ?? page.title) : 'Not on this list';
}

/** The gate at the top of every page: large on the home page, small beside the title elsewhere. */
export function GateStage() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [gate, setGate] = useState<Gate>();
  const path = usePathname();

  useEffect(() => {
    const element = canvas.current!;
    let scene: Gate | undefined;
    let ended = false;
    const load = async () => {
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const [{ Gate }] = await Promise.all([import('@/gate/gate'), document.fonts.ready]);
      if (ended) return;
      scene = new Gate(element, still);
      scene.writeLimits(LIMITS);
      stage.attach(scene);
      setGate(scene);
    };
    // Without WebGL the page works as well, just without the picture.
    load().catch(() => undefined);
    return () => {
      ended = true;
      stage.attach(undefined);
      setGate(undefined);
      scene?.dispose();
    };
  }, []);

  useEffect(() => {
    if (!gate) return;
    if (path === '/') gate.show('stage', stage.sentence);
    else gate.show('page', wordsOf(path));
  }, [gate, path]);

  useEffect(() => {
    if (!gate) return;
    const element = canvas.current!;
    let frame = 0;
    let before = 0;
    let visible = true;
    let stale = true;

    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (!visible) return;
      const passed = Math.min((now - before) / 1000, 0.05);
      before = now;
      if (!stale && !gate.moving) return;
      stale = false;
      gate.step(passed);
    };
    const resize = () => {
      const { clientWidth, clientHeight } = element;
      gate.resize(clientWidth, clientHeight, Math.min(devicePixelRatio, 2));
      stale = true;
    };
    const look = ({ clientX, clientY, pointerType }: PointerEvent) => {
      if (pointerType === 'mouse') gate.lookAt((clientX / innerWidth) * 2 - 1, (clientY / innerHeight) * 2 - 1);
    };
    let scrolled = scrollY;
    const scroll = () => {
      gate.nudge((scrollY - scrolled) * 0.004);
      scrolled = scrollY;
    };

    resize();
    frame = requestAnimationFrame(draw);
    const sizes = new ResizeObserver(resize);
    sizes.observe(element);
    const sight = new IntersectionObserver(([entry]) => (visible = entry!.isIntersecting));
    sight.observe(element);
    addEventListener('pointermove', look, { passive: true });
    addEventListener('scroll', scroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      sight.disconnect();
      removeEventListener('pointermove', look);
      removeEventListener('scroll', scroll);
    };
  }, [gate]);

  return (
    <canvas
      ref={canvas}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-x-0 top-0 h-[100svh] w-full transition-opacity duration-700 ${
        gate ? 'opacity-100' : 'opacity-0'
      }`}
    />
  );
}
