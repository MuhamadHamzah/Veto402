import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  Group,
  Mesh,
  NormalBlending,
  SRGBColorSpace,
  ShaderMaterial,
  Vector2,
} from 'three';
import { GREEN, RED, SILVER } from './colors';

export interface Offer {
  /** What the shop says it sells. */
  item: string;
  price: string;
}

const WIDTH = 1.72;
const HEIGHT = 0.96;
const PIXELS = 460; // per unit

/** The card in pieces: small triangles that fly apart when the payment is refused. */
function pieces(): BufferGeometry {
  const [columns, rows] = [9, 5];
  let seed = 402;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const grid = Array.from({ length: rows + 1 }, (_, row) =>
    Array.from({ length: columns + 1 }, (_, column) => {
      const inside = row > 0 && row < rows && column > 0 && column < columns;
      const shift = () => (inside ? (random() - 0.5) * 0.75 : 0);
      return [
        ((column + shift()) / columns - 0.5) * WIDTH,
        ((row + shift()) / rows - 0.5) * HEIGHT,
      ] as const;
    })
  );
  const position: number[] = [];
  const uv: number[] = [];
  const centre: number[] = [];
  const chance: number[] = [];
  const add = (...corners: (readonly [number, number])[]) => {
    const [x, y] = [0, 1].map((axis) => corners.reduce((sum, corner) => sum + corner[axis]!, 0) / 3);
    const lot = [random(), random(), random()];
    for (const corner of corners) {
      position.push(corner[0], corner[1], 0);
      uv.push(corner[0] / WIDTH + 0.5, corner[1] / HEIGHT + 0.5);
      centre.push(x!, y!);
      chance.push(...lot);
    }
  };
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const [a, b] = [grid[row]![column]!, grid[row]![column + 1]!];
      const [c, d] = [grid[row + 1]![column + 1]!, grid[row + 1]![column]!];
      if (random() < 0.5) {
        add(a, b, c);
        add(a, c, d);
      } else {
        add(a, b, d);
        add(b, c, d);
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  geometry.setAttribute('centre', new BufferAttribute(new Float32Array(centre), 2));
  geometry.setAttribute('chance', new BufferAttribute(new Float32Array(chance), 3));
  return geometry;
}

const vertexShader = /* glsl */ `
  attribute vec2 centre;
  attribute vec3 chance;
  uniform float broken;
  uniform vec2 hit;
  varying vec2 vUv;
  varying float vGone;

  vec3 spin(vec3 p, vec3 axis, float angle) {
    return mix(dot(axis, p) * axis, p, cos(angle)) + cross(axis, p) * sin(angle);
  }

  void main() {
    vUv = uv;
    float far = distance(centre, hit);
    float gone = clamp((broken - far * 0.16) / 0.84, 0.0, 1.0);
    vGone = gone;
    vec3 middle = vec3(centre, 0.0);
    vec3 piece = position - middle;
    vec3 axis = normalize(chance - 0.5 + vec3(0.001));
    piece = spin(piece, axis, gone * (3.0 + 9.0 * chance.x)) * (1.0 - 0.4 * gone);
    vec3 out3 = normalize(vec3(centre - hit, 0.35 + 0.9 * chance.y));
    float push = 1.0 - pow(1.0 - gone, 2.2);
    vec3 place = middle + piece + out3 * push * (0.5 + 1.7 * chance.z);
    place.y -= gone * gone * 1.1;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(place, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D map;
  uniform vec3 edge;
  uniform float glow;
  uniform float scan;
  uniform float shown;
  uniform float broken;
  varying vec2 vUv;
  varying float vGone;

  void main() {
    vec2 size = vec2(${WIDTH.toFixed(3)}, ${HEIGHT.toFixed(3)});
    vec2 p = (vUv - 0.5) * size;
    // The outline has the cut corners of the logo.
    vec2 corner = size * 0.5 - abs(p);
    float cut = (p.x * p.y < 0.0) ? 0.0 : 1.0;
    float inside = min(min(corner.x, corner.y), mix(1.0, (corner.x + corner.y - 0.13) * 0.7071, 1.0 - cut));
    float width = fwidth(inside);
    float shape = smoothstep(0.0, width, inside);
    float line = 1.0 - smoothstep(0.008, 0.008 + width * 1.5, inside);
    float halo = exp(-inside * 13.0);

    vec4 ink = texture2D(map, vUv);
    vec3 color = ink.rgb + edge * (line * (0.75 + glow) + halo * 0.35 * glow);
    // A line of light reads the card from top to bottom.
    float reading = 1.0 - vUv.y - scan;
    float on = step(0.0, scan) * step(scan, 1.0);
    color += on * vec3(0.62, 0.95, 0.76) * (exp(-abs(reading) * 90.0) * 0.9 + exp(-max(reading, 0.0) * 60.0) * step(0.0, reading) * 0.1);
    color += on * vec3(0.004, 0.02, 0.011) * step(reading, 0.0);
    color = mix(color, color + edge * 0.45, vGone);
    float alpha = shape * shown * (1.0 - smoothstep(0.55, 1.0, vGone));
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(color, alpha);
    #include <colorspace_fragment>
  }
`;

/** Text in lines that fit, with a smaller letter if there are too many. */
function wrap(context: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const longer = line ? `${line} ${word}` : word;
    if (line && context.measureText(longer).width > width) {
      lines.push(line);
      line = word;
    } else {
      line = longer;
    }
  }
  return [...lines, line];
}

function draw({ item, price }: Offer, fonts: { display: string; text: string }): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * PIXELS;
  canvas.height = HEIGHT * PIXELS;
  const context = canvas.getContext('2d')!;
  const paper = context.createLinearGradient(0, 0, canvas.width * 0.5, canvas.height);
  paper.addColorStop(0, '#1b2220');
  paper.addColorStop(1, '#0b0f0d');
  context.fillStyle = paper;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const margin = 52;
  const width = canvas.width - 2 * margin;
  let size = 68;
  let lines: string[] = [];
  do {
    size -= 4;
    context.font = `640 ${size}px ${fonts.display}`;
    lines = wrap(context, item, width);
  } while (size > 32 && lines.length * size * 1.16 > canvas.height - 180);
  context.fillStyle = '#f2f6f4';
  context.textBaseline = 'top';
  lines.slice(0, 6).forEach((line, i) => context.fillText(line, margin, 46 + i * size * 1.16));

  context.font = `500 34px ${fonts.text}`;
  context.fillStyle = '#98a39e';
  context.textBaseline = 'alphabetic';
  context.fillText(price, margin, canvas.height - 48);
  const label = 'x402';
  context.fillText(label, canvas.width - margin - context.measureText(label).width, canvas.height - 48);
  return canvas;
}

/** A payment on its way: a card with what the shop sells and what it costs. */
export class PaymentCard {
  readonly group = new Group();
  private static geometry: BufferGeometry | undefined;
  private readonly material: ShaderMaterial;
  private readonly texture: CanvasTexture;

  constructor(offer: Offer, fonts: { display: string; text: string }) {
    PaymentCard.geometry ??= pieces();
    this.texture = new CanvasTexture(draw(offer, fonts));
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      side: 2,
      blending: NormalBlending,
      uniforms: {
        map: { value: this.texture },
        edge: { value: SILVER.clone() },
        glow: { value: 0 },
        scan: { value: -1 },
        shown: { value: 0 },
        broken: { value: 0 },
        hit: { value: new Vector2(0.08, 0.02) },
      },
    });
    const mesh = new Mesh(PaymentCard.geometry, this.material);
    mesh.renderOrder = 3;
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  set shown(value: number) {
    this.material.uniforms.shown!.value = value;
  }

  /** Where the line of light is, from 0 at the top to 1 at the bottom. Other values hide it. */
  set scan(value: number) {
    this.material.uniforms.scan!.value = value;
  }

  set broken(value: number) {
    this.material.uniforms.broken!.value = value;
  }

  mark(verdict: 'signed' | 'vetoed'): void {
    (this.material.uniforms.edge!.value as Color).copy(verdict === 'signed' ? GREEN : RED);
    this.material.uniforms.glow!.value = 1;
  }

  dispose(): void {
    this.texture.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }
}
