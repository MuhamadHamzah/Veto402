import {
  CatmullRomCurve3,
  Color,
  Group,
  MathUtils,
  MeshStandardMaterial,
  NeutralToneMapping,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import { PaymentCard, type Offer } from './card';
import { GREEN, RED } from './colors';
import { LetterRing } from './letters';
import { Field, Rail, glowingMetal, ringFrame, studio } from './parts';

/** Who stops a payment, or nobody. */
export type Verdict = 'pays' | 'guard' | 'contract';
/** Large, with payments that fly through, or small and still beside the title of a page. */
export type View = 'stage' | 'page';

/** Where the first ring is on the screen, in CSS pixels. */
interface Place {
  x: number;
  y: number;
  diameter: number;
  yaw: number;
  pitch: number;
  /** Distance to the second ring. 0 hides it. */
  gap: number;
}

const RADIUS = 2;
const BAND = 0.74;
const OUTER = 2 * (RADIUS + BAND / 2 + 0.2);
const FOV = 30;
const CAMERA_Z = 12;
const GAP = 1.9;
/** Payments come from the lower left, so light starts to run there. */
const HIT = 3.9;

/** Seconds after which a payment has reached a point of its way. */
const TIMES = { arrive: 0.85, read: 1.5, guard: 1.72, contract: 2.2, away: 3.3, broken: 1.7 };

interface Flight {
  card: PaymentCard;
  verdict: Verdict;
  age: number;
  onStep: (step: 'guard' | 'contract') => void;
  guarded: boolean;
  settled: boolean;
  /** When it broke. */
  broke?: number;
}

const ease = {
  out: (x: number) => 1 - (1 - x) ** 3,
  in: (x: number) => x * x * x,
  both: (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2),
};
const part = (value: number, from: number, to: number) =>
  MathUtils.clamp((value - from) / (to - from), 0, 1);

/**
 * The picture of this site: what the owner wrote stands as a ring of letters, and every payment has to
 * pass it. Behind it is a second ring, the limits in the contract.
 */
export class Gate {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV, 1, 0.1, 60);
  private readonly gate = new Group();
  private readonly first = new Group();
  private readonly second = new Group();
  private readonly words: LetterRing;
  private readonly limits: LetterRing;
  private readonly fields = [new Field(RADIUS - BAND / 2), new Field(RADIUS * 0.86 - 0.21)] as const;
  private readonly rail: Rail;
  private readonly way: CatmullRomCurve3;
  private readonly rim = new MeshStandardMaterial({ color: '#8f9b96', metalness: 1, roughness: 0.35 });
  private readonly darkRim = new MeshStandardMaterial({ color: '#46534d', metalness: 1, roughness: 0.4 });
  private readonly fonts: { display: string; text: string };

  private flights: Flight[] = [];
  private view: View = 'stage';
  private place: Place | undefined;
  private time = 0;
  private width = 1;
  private height = 1;
  private look = { x: 0, y: 0, toX: 0, toY: 0 };
  private jolt = { z: 0, speed: 0 };
  private spin = 0;
  private spinSpeed = 0.1;
  /** Set while the viewer flies through the gate to another page. */
  private passage: { age: number; words: string; view: View } | undefined;

  constructor(canvas: HTMLCanvasElement, private readonly still = false) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.setClearColor(new Color('#000000'), 0);
    this.camera.position.z = CAMERA_Z;
    this.scene.environment = studio(this.renderer);
    this.scene.environmentIntensity = 1.2;

    const style = getComputedStyle(document.documentElement);
    this.fonts = {
      display: style.getPropertyValue('--font-archivo') || 'sans-serif',
      text: style.getPropertyValue('--font-jetbrains-mono') || 'monospace',
    };

    this.words = new LetterRing(glowingMetal(0.2), { radius: RADIUS, size: 0.5, tint: '#f1f7f4' });
    this.limits = new LetterRing(glowingMetal(0.32), { radius: RADIUS * 0.86, size: 0.25, tint: '#53635c' });
    this.first.add(this.words.group, ringFrame(RADIUS, BAND, this.rim), this.fields[0].mesh);
    this.second.add(this.limits.group, ringFrame(RADIUS * 0.86, 0.42, this.darkRim), this.fields[1].mesh);

    this.way = new CatmullRomCurve3([
      new Vector3(-1.7, -0.95, 5.4),
      new Vector3(-0.28, -0.12, 1.45),
      new Vector3(0, 0, 0),
      new Vector3(0, 0, -GAP),
      new Vector3(0, 0.05, -11),
    ]);
    this.rail = new Rail(this.way, 150);
    this.gate.add(this.first, this.second, this.rail.points);
    this.scene.add(this.gate);
  }

  /** Changes the text of the first ring. */
  write(words: string): void {
    if (this.passage) this.passage.words = words;
    else this.words.setText(words);
  }

  writeLimits(limits: string): void {
    this.limits.setText(limits);
  }

  /** Shows the gate of another page. From the large view, the viewer flies through it. */
  show(view: View, words: string): void {
    const first = !this.place;
    if (first || this.still || view === this.view) {
      this.view = view;
      this.words.setText(words, { fresh: !first && !this.still });
      if (first || this.still) this.place = this.target();
      this.spinSpeed = view === 'page' ? 1.6 : 0.1;
      return;
    }
    this.passage = { age: 0, words, view };
  }

  /** Sends a payment to the gate. `onStep` hears when the guard and the contract have decided. */
  send(offer: Offer, verdict: Verdict, onStep: Flight['onStep']): void {
    const card = new PaymentCard(offer, this.fonts);
    this.gate.add(card.group);
    this.flights.push({ card, verdict, age: 0, onStep, guarded: false, settled: false });
  }

  /** The pointer, from -1 to 1 in both directions. */
  lookAt(x: number, y: number): void {
    this.look.toX = x;
    this.look.toY = y;
  }

  /** Turns the ring by hand, for example while the page scrolls. */
  nudge(amount: number): void {
    this.spinSpeed = MathUtils.clamp(this.spinSpeed + amount, -2.4, 2.4);
  }

  resize(width: number, height: number, pixelRatio: number): void {
    this.width = width;
    this.height = height;
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.place && !this.passage) this.place = this.target();
  }

  /** Whether the next frame will differ from this one. */
  get moving(): boolean {
    return (
      this.view === 'stage' ||
      Boolean(this.passage) ||
      this.flights.length > 0 ||
      Math.abs(this.spinSpeed) > 0.004 ||
      this.time < this.restAt
    );
  }

  private restAt = 0;

  step(dt: number): void {
    this.time += dt;
    this.travel(dt);
    this.fly(dt);

    const slow = this.view === 'stage' ? 0.1 : 0;
    this.spinSpeed += (slow - this.spinSpeed) * (1 - Math.exp(-dt * 1.5));
    this.spin += this.spinSpeed * dt;
    this.words.group.rotation.z = this.spin;
    this.limits.group.rotation.z = -this.spin * 1.35;

    this.jolt.speed += (-this.jolt.z * 190 - this.jolt.speed * 11) * dt;
    this.jolt.z += this.jolt.speed * dt;
    this.first.position.z = this.jolt.z;

    this.words.update(this.time, dt);
    this.limits.update(this.time + 3, dt);
    for (const field of this.fields) field.update(this.time, dt);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    for (const { card } of this.flights) card.dispose();
    this.words.dispose();
    this.limits.dispose();
    this.renderer.dispose();
  }

  /** Where the gate belongs on this screen. */
  private target(view = this.view): Place {
    const { width: w, height: h } = this;
    if (view === 'page') {
      if (w < 640) return { x: w - 48, y: 134, diameter: 136, yaw: -0.62, pitch: 0.16, gap: 0 };
      if (w < 1100) return { x: w - 84, y: 152, diameter: 176, yaw: -0.62, pitch: 0.16, gap: 0 };
      const right = w / 2 + Math.min(w / 2 - 24, 640);
      return { x: right - 112, y: 214, diameter: 232, yaw: -0.52, pitch: 0.14, gap: 0 };
    }
    if (w < 1024) {
      const diameter = Math.min(w * 0.72, 360);
      return { x: w * 0.47, y: 88 + diameter * 0.55, diameter, yaw: -0.5, pitch: 0.1, gap: GAP };
    }
    const diameter = Math.min(h * 0.84, w * 0.49, 860);
    return { x: w * 0.7, y: h * 0.5 + 10, diameter, yaw: -0.52, pitch: 0.09, gap: GAP };
  }

  private travel(dt: number): void {
    const follow = 1 - Math.exp(-dt * 3.2);
    this.look.x += (this.look.toX - this.look.x) * follow;
    this.look.y += (this.look.toY - this.look.y) * follow;

    let place = this.target();
    let nearer = 0;
    if (this.passage) {
      this.passage.age += dt;
      const through = part(this.passage.age, 0, 0.62);
      const pull = ease.in(through);
      const centre = { x: this.width / 2, y: this.height / 2 };
      place = {
        ...place,
        x: MathUtils.lerp(place.x, centre.x, ease.both(through)),
        y: MathUtils.lerp(place.y, centre.y, ease.both(through)),
        yaw: place.yaw * (1 - ease.both(through)),
        pitch: place.pitch * (1 - ease.both(through)),
      };
      nearer = pull * (CAMERA_Z + 2.4);
      if (through === 1) {
        this.view = this.passage.view;
        this.words.setText(this.passage.words, { fresh: true });
        this.words.clearLeaving();
        this.passage = undefined;
        this.spinSpeed = 2;
        place = this.target();
        nearer = 0;
      }
    }
    this.place = place;

    // Pixels to units at the distance of the gate.
    const unit = (2 * Math.tan(MathUtils.degToRad(FOV / 2)) * CAMERA_Z) / this.height;
    const size = (place.diameter * unit) / OUTER;
    this.gate.scale.setScalar(size);
    this.gate.position.set((place.x - this.width / 2) * unit, (this.height / 2 - place.y) * unit, nearer);
    const quiet = this.passage ? 0 : 1;
    this.gate.rotation.set(
      place.pitch + this.look.y * 0.05 * quiet,
      place.yaw + this.look.x * 0.09 * quiet,
      0
    );
    const shown = place.gap > 0;
    this.second.visible = shown;
    this.second.position.z = -place.gap;
    this.rail.points.visible = shown && !this.passage;
    this.rail.update(this.time, this.renderer.getPixelRatio() * size);
  }

  private fly(dt: number): void {
    const away = this.view !== 'stage' || Boolean(this.passage);
    this.flights = this.flights.filter((flight) => {
      flight.age += dt;
      const { card, age, verdict } = flight;
      this.move(card, age, flight.broke);

      if (!flight.guarded && age >= TIMES.guard) {
        flight.guarded = true;
        this.decide(flight, 0, verdict !== 'guard');
        flight.onStep('guard');
      }
      if (!flight.settled && !flight.broke && age >= TIMES.contract) {
        flight.settled = true;
        this.decide(flight, 1, verdict !== 'contract');
        flight.onStep('contract');
      }
      const over = flight.broke ? age - flight.broke > TIMES.broken : age > TIMES.away;
      if (over || away) {
        if (!flight.guarded) flight.onStep('guard');
        if (!flight.settled && !flight.broke) flight.onStep('contract');
        card.dispose();
        return false;
      }
      return true;
    });
  }

  private decide(flight: Flight, ring: 0 | 1, allowed: boolean): void {
    const tint = allowed ? GREEN : RED;
    this.fields[ring].hit(0, 0, tint);
    (ring === 0 ? this.words : this.limits).pulse(HIT, tint.clone().multiplyScalar(allowed ? 1.5 : 2.2));
    flight.card.mark(allowed ? 'signed' : 'vetoed');
    if (allowed) return;
    flight.broke = flight.age;
    if (ring === 0) this.jolt.speed = -2.4;
  }

  /** The way of a card: it flies in, waits while the guard reads it, and moves on. */
  private move(card: PaymentCard, age: number, broke: number | undefined): void {
    const time = broke ?? age;
    const arrive = ease.out(part(time, 0, TIMES.arrive));
    const push = ease.in(part(time, TIMES.read, TIMES.guard));
    // The points of the way are at 0, 1/4, 1/2, 3/4 and 1.
    let along = 0.25 * arrive + 0.25 * push;
    if (time > TIMES.guard) along = 0.5 + 0.25 * part(time, TIMES.guard, TIMES.contract);
    if (time > TIMES.contract) along = 0.75 + 0.25 * ease.in(part(time, TIMES.contract, TIMES.away));
    this.way.getPoint(along, card.group.position);
    const waiting = arrive * (1 - push);
    card.group.position.y += Math.sin(age * 2.6) * 0.02 * waiting;
    card.group.rotation.set(-0.06 * waiting, 0.34 * (1 - part(time, TIMES.read, TIMES.guard)), 0.03 * (1 - arrive));
        card.scan = part(time, TIMES.arrive - 0.12, TIMES.read - 0.02) * 1.3 - 0.12;
    card.shown = part(age, 0, 0.35) * (1 - part(time, TIMES.contract + 0.45, TIMES.away));
    if (broke !== undefined) card.broken = part(age - broke, 0, TIMES.broken) ** 0.62;
  }
}
