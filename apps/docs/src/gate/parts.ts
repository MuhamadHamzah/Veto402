import {
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PMREMGenerator,
  PlaneGeometry,
  Points,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  type CatmullRomCurve3,
  type Texture,
  type WebGLRenderer,
} from 'three';

/** Metal whose instances can glow, each in its own colour (`instanceGlow`). */
export function glowingMetal(roughness: number): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ metalness: 1, roughness });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 instanceGlow;\nvarying vec3 vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = instanceGlow;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vGlow;');
  };
  return material;
}

/** The studio that the metal reflects: a dark room with bright silver panels and a green one below. */
export function studio(renderer: WebGLRenderer): Texture {
  const room = new Scene();
  room.add(new Mesh(new SphereGeometry(20), new MeshBasicMaterial({ color: '#1a211e', side: BackSide })));
  const panel = (color: string, strength: number, size: [number, number], at: [number, number, number]) => {
    const material = new MeshBasicMaterial({ color: new Color(color).multiplyScalar(strength), side: 2 });
    const mesh = new Mesh(new PlaneGeometry(...size), material);
    mesh.position.set(...at);
    mesh.lookAt(0, 0, 0);
    room.add(mesh);
  };
  panel('#f4faf7', 5.5, [9, 5], [-9, 7, 5]);
  panel('#dfe9e4', 2.2, [5, 9], [-12, -1, 3]);
  panel('#ffffff', 7, [12, 2.2], [2, 11, 2]);
  panel('#e8f2ed', 2.6, [3, 12], [11, 1, 5]);
  panel('#cfdad5', 0.8, [9, 9], [-4, -4, 12]);
  panel('#30d158', 3.2, [14, 3], [-2, -10, 4]);
  panel('#ffffff', 1.4, [6, 6], [0, 2, 14]);
  const generator = new PMREMGenerator(renderer);
  const { texture } = generator.fromScene(room, 0.03);
  generator.dispose();
  return texture;
}

/** The two thin rails and the marks between which the letters stand. */
export function ringFrame(radius: number, width: number, material: MeshStandardMaterial): Group {
  const group = new Group();
  for (const [at, tube] of [
    [radius - width / 2, 0.011],
    [radius + width / 2, 0.016],
  ] as const) {
    group.add(new Mesh(new TorusGeometry(at, tube, 8, 220), material));
  }
  const count = 144;
  const marks = new InstancedMesh(new BoxGeometry(0.008, 1, 0.008), material, count);
  const matrix = new Matrix4();
  const stretch = new Matrix4();
  for (let i = 0; i < count; i += 1) {
    const length = i % 12 === 0 ? 0.13 : 0.055;
    matrix.makeRotationZ((-i / count) * Math.PI * 2);
    matrix.multiply(new Matrix4().makeTranslation(0, radius + width / 2 + 0.05 + length / 2, 0));
    matrix.multiply(stretch.makeScale(1, length, 1));
    marks.setMatrixAt(i, matrix);
  }
  marks.frustumCulled = false;
  group.add(marks);
  return group;
}

const MAX_HITS = 3;

/** The field inside a ring. It is almost invisible until something touches it. */
export class Field {
  readonly mesh: Mesh<CircleGeometry, ShaderMaterial>;
  private next = 0;

  constructor(radius: number) {
    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      premultipliedAlpha: true,
      side: 2,
      uniforms: {
        time: { value: 0 },
        radius: { value: radius },
        strength: { value: 1 },
        ages: { value: Array<number>(MAX_HITS).fill(-1) },
        points: { value: Array.from({ length: MAX_HITS }, () => new Vector2()) },
        tints: { value: Array.from({ length: MAX_HITS }, () => new Color()) },
      },
      vertexShader: /* glsl */ `
        varying vec2 at;
        void main() {
          at = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float time;
        uniform float radius;
        uniform float strength;
        uniform float ages[${MAX_HITS}];
        uniform vec2 points[${MAX_HITS}];
        uniform vec3 tints[${MAX_HITS}];
        varying vec2 at;

        float hairline(float value, float weight) {
          float away = abs(fract(value) - 0.5);
          return 1.0 - smoothstep(0.0, fwidth(value) * weight, 0.5 - away);
        }

        void main() {
          float r = length(at) / radius;
          float turn = atan(at.x, at.y) / 6.2831853;
          // Fine curves, as on a banknote.
          float lines = max(
            hairline(r * 12.0 + 0.55 * sin(turn * 6.2831853 * 6.0 + time * 0.15), 1.1),
            hairline(r * 12.0 - 0.55 * sin(turn * 6.2831853 * 6.0 - time * 0.15), 1.1)
          );
          float rim = pow(r, 5.0);
          vec3 color = vec3(0.62, 0.7, 0.66) * lines * (0.003 + 0.035 * rim);
          for (int i = 0; i < ${MAX_HITS}; i++) {
            float age = ages[i];
            if (age < 0.0) continue;
            float far = distance(at, points[i]);
            float front = age * 3.6;
            float wave = exp(-pow((far - front) / 0.2, 2.0)) * exp(-age * 1.9);
            float inside = smoothstep(front, front - 1.5, far) * exp(-age * 2.6);
            color += tints[i] * (wave * (0.22 + 0.9 * lines) + inside * (0.1 + 0.55 * lines));
          }
          color *= strength;
          gl_FragColor = vec4(color, clamp(max(color.r, max(color.g, color.b)), 0.0, 1.0));
          #include <colorspace_fragment>
        }
      `,
    });
    this.mesh = new Mesh(new CircleGeometry(radius, 96), material);
    this.mesh.renderOrder = 2;
  }

  set strength(value: number) {
    this.mesh.material.uniforms.strength!.value = value;
  }

  hit(x: number, y: number, tint: Color): void {
    const { ages, points, tints } = this.mesh.material.uniforms;
    ages!.value[this.next] = 0;
    points!.value[this.next].set(x, y);
    tints!.value[this.next].copy(tint);
    this.next = (this.next + 1) % MAX_HITS;
  }

  update(time: number, dt: number): void {
    const { ages, time: clock } = this.mesh.material.uniforms;
    clock!.value = time;
    ages!.value = ages!.value.map((age: number) => (age < 0 || age > 2.5 ? -1 : age + dt));
  }
}

/** A dotted line along the way of the payments, with light that travels along it. */
export class Rail {
  readonly points: Points<BufferGeometry, ShaderMaterial>;

  constructor(curve: CatmullRomCurve3, count: number) {
    const geometry = new BufferGeometry().setFromPoints(curve.getSpacedPoints(count - 1));
    const along = Float32Array.from({ length: count }, (_, i) => i / (count - 1));
    geometry.setAttribute('along', new BufferAttribute(along, 1));
    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { time: { value: 0 }, size: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute float along;
        uniform float time;
        uniform float size;
        varying float light;
        void main() {
          float wave = fract(along * 2.0 - time * 0.22);
          light = 0.16 + 0.75 * pow(wave, 6.0);
          light *= smoothstep(0.0, 0.16, along) * smoothstep(1.0, 0.7, along);
          vec4 view = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * 26.0 / -view.z;
          gl_Position = projectionMatrix * view;
        }
      `,
      fragmentShader: /* glsl */ `
        varying float light;
        void main() {
          float dot = smoothstep(0.5, 0.32, distance(gl_PointCoord, vec2(0.5)));
          gl_FragColor = vec4(vec3(0.78, 0.86, 0.82), dot * light);
        }
      `,
    });
    this.points = new Points(geometry, material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 1;
  }

  update(time: number, size: number): void {
    const uniforms = this.points.material.uniforms;
    uniforms.time!.value = time;
    uniforms.size!.value = size;
  }
}
