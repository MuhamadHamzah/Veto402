import {
  Color,
  DynamicDrawUsage,
  Euler,
  ExtrudeGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Shape,
  ShapePath,
  Vector3,
  type BufferGeometry,
  type MeshStandardMaterial,
} from 'three';
import outlines from './glyphs.json';

const GLYPHS: Record<string, { ha: number; o: string }> = outlines.glyphs;
const EM = outlines.resolution;
const TAU = Math.PI * 2;
const CAP_HEIGHT = 0.686;
const MAX_PER_GLYPH = 96;
/** Stands between two copies of a text on a ring. */
const DIAMOND = '\u25c6';
const WIDTHS: Record<string, number> = { ' ': 0.27, [DIAMOND]: 0.5 };

const widthOf = (char: string) => WIDTHS[char] ?? (GLYPHS[char]?.ha ?? 0) / EM;

/** Letters without an outline lose their accent, or become a space. */
function drawable(text: string): string[] {
  const plain = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return Array.from(plain, (char) => (char in GLYPHS ? char : ' ')).join('').replace(/ +/g, ' ').trim().split('');
}

function shapesOf(char: string): Shape[] {
  if (char === DIAMOND) {
    const diamond = new Shape();
    diamond.moveTo(0, 0.2).lineTo(0.15, 0).lineTo(0, -0.2).lineTo(-0.15, 0).closePath();
    return [diamond];
  }
  const path = new ShapePath();
  const commands = (GLYPHS[char]?.o ?? '').split(' ');
  let next = 0;
  const number = () => Number(commands[next++]) / EM;
  while (next < commands.length) {
    const command = commands[next++];
    const x = number();
    const y = number();
    if (command === 'm') path.moveTo(x, y);
    else if (command === 'l') path.lineTo(x, y);
    else path.quadraticCurveTo(number(), number(), x, y);
  }
  return path.toShapes();
}

const solids = new Map<string, BufferGeometry>();

/** The solid of one letter, one em high, with the middle of the letter at 0, 0, 0. */
function solidOf(char: string): BufferGeometry {
  let solid = solids.get(char);
  if (!solid) {
    solid = new ExtrudeGeometry(shapesOf(char), {
      depth: 0.13,
      curveSegments: 5,
      bevelThickness: 0.018,
      bevelSize: 0.012,
      bevelOffset: -0.006,
      bevelSegments: 2,
    });
    if (char === DIAMOND) solid.translate(0, 0, -0.065);
    else solid.translate(-widthOf(char) / 2, -CAP_HEIGHT / 2, -0.065);
    solids.set(char, solid);
  }
  return solid;
}

interface Letter {
  char: string;
  /** Place on the ring, clockwise from the top. */
  angle: number;
  toAngle: number;
  size: number;
  toSize: number;
  /** 0 before the letter appears, 1 when it stands. */
  life: number;
  delay: number;
  leaving: boolean;
}

/** Light that runs around the ring in both directions, from `angle` on. */
interface Wave {
  angle: number;
  age: number;
  color: Color;
}

/** The same angle, between minus half a turn and half a turn. */
const near = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));
/** From 0 to 1, a little too far and back. */
const settle = (x: number) => 1 + 2.4 * (x - 1) ** 3 + 1.4 * (x - 1) ** 2;

const position = new Vector3();
const scale = new Vector3();
const euler = new Euler();
const quaternion = new Quaternion();
const matrix = new Matrix4();
const light = new Color();

/** A text around a circle, letter by letter, as solid metal. */
export class LetterRing {
  readonly group = new Group();
  private readonly meshes = new Map<string, InstancedMesh>();
  private readonly tint: Color;
  private letters: Letter[] = [];
  private waves: Wave[] = [];
  private text = '';

  constructor(
    private readonly material: MeshStandardMaterial,
    private readonly options: { radius: number; size: number; tint: string }
  ) {
    this.tint = new Color(options.tint);
  }

  /** Letters that stay move to their new place. The others leave, and new ones step in. */
  setText(text: string, { fresh = false } = {}): void {
    if (text === this.text && !fresh) return;
    this.text = text;
    const { radius, size: ideal } = this.options;
    const phrase = [...drawable(text), ' ', DIAMOND, ' '];
    const width = phrase.reduce((sum, char) => sum + widthOf(char), 0);
    const around = TAU * radius;
    const copies = Math.max(1, Math.round(around / (width * ideal * 1.08)));
    const size = Math.min(ideal * 1.12, around / (copies * width * 1.02));

    const places: { char: string; angle: number }[] = [];
    let at = 0;
    for (let copy = 0; copy < copies; copy += 1) {
      for (const char of phrase) {
        const step = (widthOf(char) * TAU) / (copies * width);
        if (char !== ' ') places.push({ char, angle: at + step / 2 });
        at += step;
      }
    }

    const standing = fresh ? [] : this.letters.filter((letter) => !letter.leaving);
    const kept = new Set<Letter>();
    const next = places.map(({ char, angle }): Letter => {
      let best: Letter | undefined;
      let distance = 0.7;
      for (const letter of standing) {
        const away = Math.abs(near(letter.toAngle - angle));
        if (letter.char === char && !kept.has(letter) && away < distance) {
          best = letter;
          distance = away;
        }
      }
      if (best) {
        kept.add(best);
        best.toAngle = best.angle + near(angle - best.angle);
        best.toSize = size;
        return best;
      }
      const delay = standing.length ? 0.05 : 0.15 + (angle / TAU) * 0.8;
      return { char, angle, toAngle: angle, size, toSize: size, life: 0, delay, leaving: false };
    });
    const gone = this.letters.filter((letter) => !kept.has(letter));
    for (const letter of gone) {
      if (!letter.leaving && fresh) letter.delay = ((letter.angle + 2 * TAU) % TAU) / TAU / 3;
      letter.leaving = true;
    }
    this.letters = [...next, ...gone];
  }

  /** Drops the letters that are on their way out. */
  clearLeaving(): void {
    this.letters = this.letters.filter((letter) => !letter.leaving);
  }

  /** Sends light around the ring, from the place that is now at `angle`. */
  pulse(angle: number, color: Color): void {
    this.waves = [...this.waves.slice(-3), { angle: angle + this.group.rotation.z, age: 0, color }];
  }

  update(time: number, dt: number): void {
    const used = new Map<string, number>();
    const follow = 1 - Math.exp(-dt * 7);
    for (const wave of this.waves) wave.age += dt;
    this.waves = this.waves.filter((wave) => wave.age < 2.2);

    for (const letter of this.letters) {
      if (letter.delay > 0) letter.delay -= dt;
      else letter.life = Math.min(1, letter.life + (letter.leaving ? -dt * 2.6 : dt * 1.7));
      letter.angle += (letter.toAngle - letter.angle) * follow;
      letter.size += (letter.toSize - letter.size) * follow;
    }
    this.letters = this.letters.filter((letter) => letter.life > 0 || !letter.leaving);

    for (const { char, angle, size, life, leaving } of this.letters) {
      const index = used.get(char) ?? 0;
      if (life <= 0 || index >= MAX_PER_GLYPH) continue;
      const mesh = this.meshFor(char);
      used.set(char, index + 1);

      const away = 1 - life;
      const radius = this.options.radius + away * (leaving ? 0.7 : 0.35);
      const depth = (leaving ? -1.1 : 0.9) * away * away;
      // Every letter sways a little, so that reflections run around the ring.
      const sway = Math.sin(angle * 3 + time * 0.9);
      position.set(Math.sin(angle) * radius, Math.cos(angle) * radius, depth);
      euler.set(0.05 * sway, 0.13 * sway + away * (leaving ? -2.4 : 2.8), -angle, 'ZYX');
      scale.setScalar(Math.max(1e-4, size * (leaving ? life * life : settle(life))));
      mesh.setMatrixAt(index, matrix.compose(position, quaternion.setFromEuler(euler), scale));

      light.setRGB(0, 0, 0);
      for (const wave of this.waves) {
        const behind = (Math.abs(near(angle - wave.angle)) - wave.age * 3.4) / 0.5;
        const strength = Math.exp(-behind * behind - wave.age * 0.9);
        light.r += wave.color.r * strength;
        light.g += wave.color.g * strength;
        light.b += wave.color.b * strength;
      }
      const glow = mesh.geometry.getAttribute('instanceGlow') as InstancedBufferAttribute;
      glow.setXYZ(index, light.r, light.g, light.b);
    }

    for (const [char, mesh] of this.meshes) {
      mesh.count = used.get(char) ?? 0;
      mesh.instanceMatrix.needsUpdate = true;
      (mesh.geometry.getAttribute('instanceGlow') as InstancedBufferAttribute).needsUpdate = true;
    }
  }

  dispose(): void {
    for (const mesh of this.meshes.values()) {
      mesh.geometry.dispose();
      mesh.dispose();
    }
  }

  private meshFor(char: string): InstancedMesh {
    let mesh = this.meshes.get(char);
    if (!mesh) {
      const solid = solidOf(char).clone();
      const glow = new InstancedBufferAttribute(new Float32Array(MAX_PER_GLYPH * 3), 3);
      solid.setAttribute('instanceGlow', glow.setUsage(DynamicDrawUsage));
      mesh = new InstancedMesh(solid, this.material, MAX_PER_GLYPH);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false; // its letters are far from its own centre
      for (let i = 0; i < MAX_PER_GLYPH; i += 1) mesh.setColorAt(i, this.tint);
      this.meshes.set(char, mesh);
      this.group.add(mesh);
    }
    return mesh;
  }
}
