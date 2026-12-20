/**
 * 3D renderer ("3D diorama, 2D rules").
 *
 * The game still runs entirely on the flat 2D rules in src/core: walls are segments, the cloud is a circle,
 * scoring counts sight lines on the ground plane. This file only draws that state as a raised deck:
 * world (x, y) maps to three.js (x - 800, height, y - 480), so 1 world unit = 1 scene unit.
 *
 * The searchlight beams are not shadow-mapped lights: they are fans built from the same ray casts the rules
 * use (walls and the cloud stop them), so what looks lit is exactly what a watcher can see.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { deckPrint, blockPrint, inset } from './deck';
import { billow, contacts, smokeScale } from './bloom';
import { followThrough } from './launch';
import { at, director, rest } from './camera';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

import cloudSeaUrl from '../assets/cloud-sea.jpg';
import skyUrl from '../assets/sky.jpg';
import smokeAUrl from '../assets/smoke-a.png';
import smokeBUrl from '../assets/smoke-b.png';
import { raycast, segmentCircleEntry } from '../core/geom';
import { EDGE_SECONDS, flightPose, flightTrail } from '../core/flight';
import { padPosition } from '../core/resolution';
import type { Cloud, Segment, SightLine, Vec } from '../core/types';
import { ARENA, THROW, type Level } from './levels';
import { CRESTS, squadPoses } from './squad';
import { TIMING, arrival, smooth, finalePush, type GameState } from './state';

const CX = 800;
const CZ = 480;
const EYE_HEIGHT = 46;

const C = {
  bg: 0x8fc8f4,
  fog: 0xcfe6fb,
  orange: 0xff7a2e,
  sky: 0x5cb8ff,
  blue: 0x19a7ff,
  cyan: 0x7fe0ff,
  white: 0xf4f9ff,
  coral: 0xff5a6a,
  mint: 0x3df2b4,
  amber: 0xffc857,
};

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOutCubic = (t: number): number => 1 - Math.pow(1 - clamp01(t), 3);
function surface(canvas: HTMLCanvasElement) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** The crossing lane: chevrons that scroll in the running direction. */
function laneTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  g.clearRect(0, 0, 128, 128);
  g.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  g.lineWidth = 10;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(36, 30);
  g.lineTo(80, 64);
  g.lineTo(36, 98);
  g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** A soft round glow used for blob shadows and the canister halo. */
function glowTexture(inner: string, outer: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, inner);
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Height of a building, from its footprint, so big blocks read as towers. */
function heightOf(poly: Vec[]): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const size = Math.sqrt((maxX - minX) * (maxY - minY));
  return 46 + Math.min(54, size * 0.14);
}

/**
 * The camera's view drawn from the very sight lines the score uses: one ray to each scored sample point on the crossing,
 * with a few rays between neighbours so wall and cloud edges stay smooth. A sliver that slips between two blocked
 * samples is cut short, so a beam can only reach the lane where a scored sight line is open.
 */
export function sampleFan(origin: Vec, samples: Vec[], walls: Segment[], clouds: Cloud[], maxDistance: number, sub = 3, scored?: SightLine[]): Vec[] {
  const cast = (target: Vec): { dir: Vec; d: number; reach: number } => {
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const reach = Math.hypot(dx, dy) || 1;
    const dir = { x: dx / reach, y: dy / reach };
    const hit = raycast(origin, dir, maxDistance, walls);
    let d = hit ? hit.distance : maxDistance;
    const end = { x: origin.x + dir.x * d, y: origin.y + dir.y * d };
    for (const cloud of clouds) {
      const entry = segmentCircleEntry(origin, end, cloud.center, cloud.radius);
      if (entry) d = Math.min(d, Math.hypot(entry.x - origin.x, entry.y - origin.y));
    }
    return { dir, d, reach };
  };
  // Scored rays stop exactly at the resolved obstruction. Only decorative rays need a new cast.
  const main = samples.map((sample, i) => {
    const line = scored?.[i];
    if (!line) return cast(sample);
    const reach = Math.hypot(sample.x - origin.x, sample.y - origin.y) || 1;
    const dir = { x: (sample.x - origin.x) / reach, y: (sample.y - origin.y) / reach };
    return { dir, reach, d: Math.hypot(line.end.x - origin.x, line.end.y - origin.y) };
  });
  const points: Vec[] = [];
  main.forEach((m, i) => {
    points.push(scored?.[i].end ?? { x: origin.x + m.dir.x * m.d, y: origin.y + m.dir.y * m.d });
    const next = main[i + 1];
    if (!next) return;
    const eitherOpen = scored
      ? scored[i].state === 'open' || scored[i + 1].state === 'open'
      : m.d >= m.reach - 1e-3 || next.d >= next.reach - 1e-3;
    // How far along its own sight line each blocked neighbour got; an in-between ray may go no further than that.
    const cap = Math.max(m.d / m.reach, next.d / next.reach);
    for (let k = 1; k <= sub; k++) {
      const t = k / (sub + 1);
      const c = cast({ x: samples[i].x + (samples[i + 1].x - samples[i].x) * t, y: samples[i].y + (samples[i + 1].y - samples[i].y) * t });
      const limit = scored ? Math.min(c.d, c.reach) : c.d;
      const d = eitherOpen ? limit : Math.min(limit, cap * c.reach);
      points.push({ x: origin.x + c.dir.x * d, y: origin.y + c.dir.y * d });
    }
  });
  return points;
}

interface WatcherRig {
  spill: THREE.Mesh;
  group: THREE.Group;
  head: THREE.Object3D;
  eye: THREE.Mesh;
  floor: THREE.Mesh;
  beam: THREE.Mesh;
  scan: THREE.Mesh;
  light: THREE.PointLight;
  coverage?: GameState['baseline'];
  fan: Vec[];
}

export interface Renderer3D {
  readonly texturesReady: Promise<void>;
  canvas: HTMLCanvasElement;
  /** Size the drawing buffer to the stage, in CSS pixels. */
  resize(width: number, height: number, dpr: number): void;
  /** Draw one frame of the given state. */
  render(state: GameState, reduced?: boolean, hero?: boolean): void;
  /** The world point on the ground under a screen position, or null if the ray misses the ground. */
  screenToWorld(clientX: number, clientY: number): Vec | null;
  /** Screen position (CSS pixels relative to the canvas) of a world point at a height. */
  project(p: Vec, h?: number): { x: number; y: number };
  /** Release the GPU and remove the canvas and overlays (used when switching to safe mode). */
  dispose(): void;
  /** GPU object counts, for soak tests. */
  stats(): { geometries: number; textures: number; programs: number };
}

// Wind chicks. A swept double plume, cream cheek discs, stubby wings
// and a flying scarf keep the pose legible from overhead and at the finish.
function makeFigurine(overlay: boolean, index = 0) {
  const group = new THREE.Group(), body = new THREE.Group(), head = new THREE.Group();
  group.add(body);
  body.add(head);
  head.position.set(1,26,0);
  const [down, scarf, ink, bill, crest, cream] =
    [0xffb22b, 0x1260bf, 0x130e28, 0xff5312, CRESTS[index], 0xfff4cf].map(color =>
      new THREE.MeshStandardMaterial({color, roughness:0.62, transparent:overlay}));
  const mats = [down, scarf, ink, bill, crest, cream];
  // The plume tip is the last part to vanish in the mist.
  const mist = { value: new THREE.Vector2() };
  if (overlay) for (const mat of mats) {
    mat.onBeforeCompile = shader => {
      shader.uniforms.mist = mist;
      shader.uniforms.lamp = { value: mat === crest ? 1 : 0 };
      shader.vertexShader = 'varying vec3 mistPoint;\n' + shader.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\n mistPoint = (modelMatrix * vec4(transformed, 1.)).xyz;',
      );
      shader.fragmentShader = 'varying vec3 mistPoint; uniform vec2 mist; uniform float lamp;\n' +
        shader.fragmentShader.replace('#include <colorspace_fragment>', `
          #include <colorspace_fragment>
          if (mist.x > 0.) {
            float curl = sin(mistPoint.x * .096 + mistPoint.z * .074 + mist.y);
            float rise = smoothstep(10., 40., mistPoint.y + 9. * curl);
            float rim = pow(1. - abs(dot(normalize(vViewPosition), normal)), 3.);
            vec3 haze = mix(vec3(.035,.24,.49), vec3(.13,.5,.76), rise);
            haze += vec3(.18,.34,.34) * rim;
            gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(haze, vec3(.7,1.,1.), lamp), mist.x);
            gl_FragColor.a *= mix(1., .025 + .27 * rise + .55 * lamp, mist.x);
          }`);
    };
  }
  ink.roughness = 0.24;
  down.emissive.set(0x753206);
  bill.emissive.set(0x8e1d00);
  crest.emissive.copy(crest.color).multiplyScalar(0.32);
  const add = (parent: THREE.Group, geo: THREE.BufferGeometry, m: THREE.Material, x:number,y:number,z:number) => {
    const mesh = new THREE.Mesh(geo,m);
    mesh.position.set(x,y,z);
    // Each courier already has a soft contact shadow below its feet.
    mesh.castShadow = !overlay;
    mesh.renderOrder = overlay ? 50 : 0;
    parent.add(mesh);
    return mesh;
  };
  const ball = new THREE.SphereGeometry(1,16,12);
  function oval(parent: THREE.Group, mat: THREE.Material, x:number,y:number,z:number,
                length:number,height:number,width:number, tilt = 0) {
    const part = add(parent,ball,mat,x,y,z);
    part.scale.set(length,height,width);
    part.rotation.z = tilt;
    return part;
  }
  oval(body, down,-1,15,0, 10,9,10);
  oval(body, cream,3,14,0, 7,7,8);
  oval(body, scarf,0,19,0, 11,4,12);
  const tail = oval(body, scarf,-13,19,0, 9,2.4,4, -0.32);
  oval(head, down,0,1,0, 11.8,11.4,13.6);
  const plume = oval(head, crest,-4,13,0, 10,3.6,3.8,-0.68);
  oval(head, crest,-9,10,0, 8,2.7,3,-0.18);
  const legs = [], arms = [], eyes = [];
  for (const side of [-1,1]) {
    oval(head,cream,7.6,0,side*5.3, 4.8,7.4,6.9);
    eyes.push(oval(head,ink,11.8,1.4,side*5.9, 1.45,2.75,1.85));
    oval(head,cream,13.14,2.43,side*5.9+.55, .48,.82,.64);
    oval(head,bill,10,-2,side*9.6, 1.4,1,2);
    const leg = new THREE.Group(), arm = new THREE.Group();
    body.add(leg,arm);
    leg.position.set(0,10,4.4*side);
    arm.position.set(-1,18,10*side);
    oval(leg,ink,0,-3,0, 1.65,4,1.65);
    oval(leg,bill,2,-7.4,0, 6.2,2.65,3.6);
    oval(arm,down,-2,-4,0, 4.8,7.8,2.9,-0.45);
    oval(arm,cream,-4,-8,0, 3.6,5.4,2.4,-0.45);
    legs.push(leg);
    arms.push(arm);
  }
  oval(head,bill,12,-1.9,0, 5.5,2.25,4.4);
  const chin = oval(head,bill,12,-3.5,0, 4,1.6,3.6);
  return { group, body, head, chin, eyes, legs, arms, mist, down, scarf, crest, tail, plume };
}
type Figurine = ReturnType<typeof makeFigurine>;

/**
 * `allowSoftware` lets a forced 3D view run on a software-drawn WebGL context; by default that case throws,
 * so the caller falls back to the flat safe mode instead of crawling at a few frames a second.
 */
export function createRenderer3D(canvas: HTMLCanvasElement, allowSoftware = false): Renderer3D {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
    failIfMajorPerformanceCaveat: !allowSoftware,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.82;
  renderer.shadowMap.enabled = true;
  // Reuse the depth pass between updates of the slow scanner heads.
  // Moving walls, launches and smoke still get fresh shadows in motion.
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  let shadowTime = -Infinity;
  let shadowPhase: GameState['phase'] | undefined;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(C.bg);
  // A faint studio environment gives the wet floor and metal something to reflect.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.25;
  scene.fog = new THREE.Fog(C.fog, 2260, 4200);

  const camera = new THREE.PerspectiveCamera(30, 16 / 9, 10, 9000);
  const updateCamera = director(camera);
  rest(camera);

  const images = new THREE.LoadingManager();
  const texturesReady = new Promise<void>(resolve => { images.onLoad = resolve; });
  const loader = new THREE.TextureLoader(images);
  const tex = (url: string, repeat?: number): THREE.Texture => {
    const t = loader.load(url);
    t.colorSpace = THREE.SRGBColorSpace;
    if (repeat) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(repeat, repeat);
    }
    t.anisotropy = 8;
    return t;
  };
  const floorTex = surface(deckPrint());
  const blockTopTex = surface(blockPrint());
  blockTopTex.repeat.set(1/192, 1/96);
  const skyTex = tex(skyUrl);
  skyTex.repeat.set(0.82,0.51);
  skyTex.offset.set(0.09,0.048);
  const cloudSeaTex = tex(cloudSeaUrl);
  const smokeTex = [tex(smokeAUrl), tex(smokeBUrl)];
  const shadowTex = glowTexture('rgba(0,0,0,0.65)', 'rgba(0,0,0,0)');
  const haloTex = glowTexture('rgba(255,255,255,1)', 'rgba(255,255,255,0)');
  const lane = laneTexture();

  // ---------- Lights: late-morning sun over a sea of clouds. ----------
  scene.background = skyTex;
  // Switch skies without loading a texture or compiling a program mid-run.
  const dusk = { value: 0 };
  const horizon = document.createElement('canvas');
  horizon.width = 2;
  horizon.height = 256;
  const sky = horizon.getContext('2d')!;
  const sunset = sky.createLinearGradient(0,0,0,horizon.height);
  sunset.addColorStop(0,'#483e8b');
  sunset.addColorStop(0.47,'#ed879b');
  sunset.addColorStop(0.68,'#ffda92');
  sunset.addColorStop(1,'#bc749c');
  sky.fillStyle = sunset;
  sky.fillRect(0,0,horizon.width,horizon.height);
  const evening = new THREE.CanvasTexture(horizon);
  evening.colorSpace = THREE.SRGBColorSpace;
  renderer.initTexture(evening);
  const skyLight = new THREE.HemisphereLight(0xcfe6ff, 0x96b1e2, 1.55);
  scene.add(skyLight);
  const moon = new THREE.DirectionalLight(0xfff1dc, 2.16);
  moon.position.set(-620, 1250, -520);
  moon.target.position.set(0, 0, 0);
  moon.castShadow = true;
  moon.shadow.mapSize.set(1536, 1536);
  const sc = moon.shadow.camera;
  sc.left = -900;
  sc.right = 900;
  sc.top = 825;
  sc.bottom = -825;
  sc.near = 100;
  sc.far = 3200;
  moon.shadow.bias = -0.0005;
  moon.shadow.radius = 3;
  scene.add(moon, moon.target);
  const flashLight = new THREE.AmbientLight(0xdfffee, 0);
  scene.add(flashLight);

  // ---------- Static world: the deck floor, the deck slab, its glass edge and the sky around it. ----------
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ARENA.w, ARENA.h),
    new THREE.MeshStandardMaterial({ map: floorTex, color: 0xffffff, roughness: 0.82, metalness: 0.02 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(ARENA.x + ARENA.w / 2 - CX, 0, ARENA.y + ARENA.h / 2 - CZ);
  floor.receiveShadow = true;
  scene.add(floor);

  // A sea of clouds far below the deck.
  const sea = new THREE.Mesh(
    new THREE.PlaneGeometry(4500, 2670),
    new THREE.MeshBasicMaterial({ map: cloudSeaTex, transparent: true, depthWrite: false, fog: false }),
  );
  sea.rotation.x = -Math.PI / 2;
  sea.position.y = -900;
  sea.renderOrder = -100;
  scene.add(sea);

  // Grade the distant clouds and the printed floor before lighting. Scanner
  // cones, route colours and the live landing ring stay in their own palette.
  sea.material.onBeforeCompile = shader => {
    shader.uniforms.dusk = dusk;
    shader.fragmentShader = 'uniform float dusk;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
      #include <map_fragment>
      if (dusk > .5) {
        float l = dot(diffuseColor.rgb,vec3(.25,.55,.2));
        vec3 clouds = mix(vec3(.055,.025,.24),vec3(.65,.12,.31),smoothstep(.05,.67,l));
        clouds = mix(clouds,vec3(1.6,.76,.28),smoothstep(.47,.95,l));
        diffuseColor.rgb = clouds;
      }
      vec2 edge = min(vMapUv,1.-vMapUv);
      diffuseColor.a *= smoothstep(0.,.065,min(edge.x,edge.y));`);
  };
  floor.material.onBeforeCompile = shader => {
    shader.uniforms.dusk = dusk;
    shader.fragmentShader = 'uniform float dusk;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
      #include <map_fragment>
      if (dusk > .5) {
        float shade = smoothstep(.03,.97,.64*vMapUv.x+.36*(1.-vMapUv.y));
        diffuseColor.rgb *= mix(vec3(1.35,.87,.68),vec3(.36,.41,.93),shade);
      }`);
  };

  const ax0 = ARENA.x - CX;
  const ax1 = ARENA.x + ARENA.w - CX;
  const az0 = ARENA.y - CZ;
  const az1 = ARENA.y + ARENA.h - CZ;
  const railMat = new THREE.MeshStandardMaterial({ color: 0x497ca1, metalness: 0.48, roughness: 0.5 });
  const accent = new THREE.MeshBasicMaterial({ color: C.cyan, toneMapped:false });
  {
    // White ceramic rim over the recessed flotation frame.
    const slabMat = new THREE.MeshStandardMaterial({ color: 0xf1faff, roughness: 0.36 });
    const underMat = new THREE.MeshStandardMaterial({ color: 0x173564, roughness: 0.44 });
    const slab = new THREE.Mesh(new RoundedBoxGeometry(ARENA.w + 62, 46, ARENA.h + 62, 2, 13), slabMat);
    slab.position.set((ax0 + ax1) / 2, -23.5, (az0 + az1) / 2);
    slab.receiveShadow = true;
    scene.add(slab);
    const under = new THREE.Mesh(new THREE.BoxGeometry(ARENA.w + 20, 90, ARENA.h + 20), underMat);
    under.position.set((ax0 + ax1) / 2, -92, (az0 + az1) / 2);
    scene.add(under);
    for (const sign of [-1,1]) {
      const light = new THREE.Mesh(new THREE.BoxGeometry(ARENA.w-80,9,8),accent);
      light.position.set(0,-58,sign*(az1+10));
      scene.add(light);
      for (let i=-3;i<=3;i++) {
        const brace = new THREE.Mesh(new RoundedBoxGeometry(66,43,32,1,6),underMat);
        brace.position.set(i*233,-11,sign*(az1+18));
        scene.add(brace);
        const seam = new THREE.Mesh(new THREE.BoxGeometry(46,3,7),accent);
        seam.position.set(i*233,11,sign*(az1+20));
        scene.add(seam);
      }
    }

    // The bounce wall: a low clear glass barrier with an aluminium rail and a metal kick plate.
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xd6f1ff,
      transparent: true,
      opacity: 0.26,
      roughness: 0.4,
      metalness: 0,
      depthWrite: false,
    });
    const H = 34;
    const T = 6;
    const edge = (w: number, d: number, x: number, z: number): void => {
      const glass = new THREE.Mesh(new THREE.BoxGeometry(w, H, d), glassMat);
      glass.position.set(x, H / 2 + 4, z);
      glass.renderOrder = 2;
      scene.add(glass);
      const rail = new THREE.Mesh(new THREE.BoxGeometry(w + 4, 4, d + 4), railMat);
      rail.position.set(x, H + 6, z);
      rail.castShadow = true;
      scene.add(rail);
      const kick = new THREE.Mesh(new THREE.BoxGeometry(w + 2, 6, d + 2), railMat);
      kick.position.set(x, 3, z);
      scene.add(kick);
    };
    edge(ARENA.w + 2 * T, T, (ax0 + ax1) / 2, az0 - T / 2);
    edge(ARENA.w + 2 * T, T, (ax0 + ax1) / 2, az1 + T / 2);
    edge(T, ARENA.h, ax0 - T / 2, (az0 + az1) / 2);
    edge(T, ARENA.h, ax1 + T / 2, (az0 + az1) / 2);
    // Posts every few metres so the barrier reads as solid.
    const postGeo = new THREE.BoxGeometry(5, H + 4, 5);
    for (let x = ax0; x <= ax1 + 1; x += 150) {
      for (const z of [az0 - T / 2, az1 + T / 2]) {
        const post = new THREE.Mesh(postGeo, railMat);
        post.position.set(x, H / 2 + 4, z);
        scene.add(post);
      }
    }
    for (let z = az0; z <= az1 + 1; z += 148) {
      for (const x of [ax0 - T / 2, ax1 + T / 2]) {
        const post = new THREE.Mesh(postGeo, railMat);
        post.position.set(x, H / 2 + 4, z);
        scene.add(post);
      }
    }
  }

  // Outlying platforms, mooring towers and two hovering drones.
  const drones: THREE.Group[] = [];
  {
    const platMat = new THREE.MeshStandardMaterial({ color: 0xe4f7ff, roughness: 0.8 });
    const platUnder = new THREE.MeshStandardMaterial({ color: 0x345589, roughness: 0.9 });
    const platform = (w: number, d: number, x: number, y: number, z: number): void => {
      const top = new THREE.Mesh(new THREE.BoxGeometry(w, 22, d), platMat);
      top.position.set(x, y, z);
      scene.add(top);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(w, d) * 0.32, Math.min(w, d) * 0.12, 70, 6), platUnder);
      base.position.set(x, y - 46, z);
      scene.add(base);
    };
    platform(260, 200, -1080, -160, -640);
    platform(200, 170, 1120, -230, -560);
    platform(320, 230, 1080, -140, 640);
    platform(180, 150, -1140, -260, 560);

    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 0.4, metalness: 0.2 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x2b313b, roughness: 0.5, metalness: 0.5 });
    const rotorMat = new THREE.MeshBasicMaterial({ color: 0x8ea0b4, transparent: true, opacity: 0.45 });
    const makeDrone = (x: number, y: number, z: number): void => {
      const d = new THREE.Group();
      d.add(new THREE.Mesh(new THREE.BoxGeometry(34, 10, 22), bodyMat));
      const lens = new THREE.Mesh(new THREE.SphereGeometry(6, 12, 10), darkMat);
      lens.position.set(14, -7, 0);
      d.add(lens);
      for (const [px, pz] of [[-22, -18], [22, -18], [-22, 18], [22, 18]]) {
        const arm = new THREE.Mesh(new THREE.BoxGeometry(20, 3, 3), darkMat);
        arm.position.set(px / 2, 2, pz / 2);
        arm.rotation.y = Math.atan2(pz, px);
        d.add(arm);
        const rotor = new THREE.Mesh(new THREE.CylinderGeometry(11, 11, 1, 16), rotorMat);
        rotor.position.set(px, 5, pz);
        d.add(rotor);
      }
      d.position.set(x, y, z);
      d.userData.base = new THREE.Vector3(x, y, z);
      scene.add(d);
      drones.push(d);
    };
    makeDrone(-808, 35, -257);
    makeDrone(848, 68, 175);

    for (let i=0; i<12; i++) {
      const a = i*Math.PI/6;
      const x = Math.cos(a)*1760, z = Math.sin(a)*1640;
      const y = -280 + Math.cos(i*19)*180;
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(69,116,600,8),platUnder);
      tower.position.set(x,y-310,z);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(125,9,6,36),accent);
      rim.rotation.x = Math.PI/2;
      rim.position.set(x,y-65,z);
      scene.add(tower,rim);
      platform(182,182,x,y,z);
    }
  }

  // ---------- Per-level objects. ----------
  let levelGroup: THREE.Group | null = null;
  let levelId = '';
  let laneMesh: THREE.Mesh | null = null;
  let thrower: THREE.Group | null = null;
  let throwerArrow: THREE.Object3D | null = null;
  // Reparent the same painted figure before the previous level is retired.
  const throwerFigure = makeFigurine(false);
  const rigs: WatcherRig[] = [];
  const lifts: THREE.Mesh[] = [];
  let deckTrim: THREE.MeshStandardMaterial;
  const sockets: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
  const shells: THREE.Group[] = [];

  const beamFloorMat = new THREE.MeshBasicMaterial({
    color: C.orange,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const beamVolumeMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { color: { value: new THREE.Color(C.orange) }, strength: { value: 0.42 } },
    vertexShader: `
      attribute float fade;
      varying float vFade;
      void main() {
        vFade = fade;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 color;
      uniform float strength;
      varying float vFade;
      void main() {
        gl_FragColor = vec4(color, strength * vFade);
      }`,
  });

  // A second soft layer, also cut off at the scored endpoints.
  const beamSpillMat = beamVolumeMat.clone();
  beamSpillMat.uniforms.strength.value = 0.16;

  /** Textures made for the current level only; released when the next level is built. */
  let levelTextures: THREE.Texture[] = [];
  /** The previous level, kept until the new one has drawn once so its shader programs stay cached. */
  const retired: { group: THREE.Object3D; textures: THREE.Texture[] }[] = [];
  /** A fixed set of watcher glow lights. The light count never changes, so no map or throw forces a shader rebuild. */
  const RIG_LIGHTS = 4;
  const rigLights: THREE.PointLight[] = [];
  for (let i = 0; i < RIG_LIGHTS; i++) {
    const light = new THREE.PointLight(C.orange, 0, 200, 1.6);
    scene.add(light);
    rigLights.push(light);
  }

  function disposeGroup(g: THREE.Object3D, textures: THREE.Texture[]): void {
    g.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mats = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
      // Shared materials (beams) live for the whole session; per-level ones go with the level.
      for (const m of mats) if (m !== beamFloorMat && m !== beamSpillMat && m !== beamVolumeMat) m.dispose();
    });
    textures.forEach((t) => t.dispose());
  }

  function buildLevel(level: Level): void {
    if (levelGroup) {
      scene.remove(levelGroup);
      retired.push({ group: levelGroup, textures: levelTextures });
      levelTextures = [];
    }
    rigLights.forEach((l) => (l.intensity = 0));
    rigs.length = 0;
    sockets.length = lifts.length = shells.length = 0;
    levelGroup = new THREE.Group();
    levelId = level.id;

    const navy = new THREE.MeshStandardMaterial({color:0x162c54,roughness:0.45,metalness:0.25});
    const trim = new THREE.MeshStandardMaterial({color:0xc9e3f8,roughness:0.29,metalness:0.52});
    deckTrim = trim;
    const rubber = new THREE.MeshStandardMaterial({color:0x0a162f,roughness:0.87});
    const top = new THREE.MeshStandardMaterial({map:blockTopTex,roughness:0.4,metalness:0.12});
    for (const poly of level.blocks) {
      const shell = new THREE.Group();
      shells.push(shell);
      levelGroup.add(shell);
      const h = heightOf(poly)*0.83;
      function layer(bottom:number, height:number, bevel:number, margin:number, mat:THREE.Material) {
        const shape = new THREE.Shape(inset(poly, margin+bevel).map(p => new THREE.Vector2(p.x-CX,CZ-p.y)));
        const geo = new THREE.ExtrudeGeometry(shape,{depth:height-2*bevel,bevelEnabled:bevel>0,
          bevelSize:bevel,bevelThickness:bevel,bevelSegments:2});
        geo.rotateX(-Math.PI/2);
        const m = new THREE.Mesh(geo,mat);
        m.position.y = bottom+bevel;
        m.castShadow = m.receiveShadow = true;
        shell.add(m);
      }
      layer(0,14,2,0,rubber);
      layer(13,h-19,4,1,navy);
      layer(h-8,9,3,1,trim);
      layer(h,4,1,7,top);
      layer(14,4,1,0,trim);
    }

    // Crossing lane and the two safe pads.
    const { a, b } = level.crossing;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const heading = Math.atan2(b.y - a.y, b.x - a.x);
    const laneTex = lane.clone();
    laneTex.needsUpdate = true;
    levelTextures.push(laneTex);
    laneTex.repeat.set(len / 60, 1);
    const laneMat = new THREE.MeshBasicMaterial({
      map: laneTex,
      color: 0xffffff,
      transparent: true,
      opacity: 1,
      depthWrite: false,
    });
    laneMesh = new THREE.Mesh(new THREE.PlaneGeometry(len, 60), laneMat);
    laneMesh.renderOrder = 1;
    laneMesh.rotation.x = -Math.PI / 2;
    laneMesh.rotation.z = -heading;
    laneMesh.position.copy(at(mid, 1.2));
    levelGroup.add(laneMesh);
    const laneBase = new THREE.Mesh(
      new THREE.PlaneGeometry(len, 66),
      new THREE.MeshStandardMaterial({ color: 0x0360d4, emissive:0x011450, roughness:0.36 }),
    );
    laneBase.receiveShadow = true;
    laneBase.rotation.copy(laneMesh.rotation);
    laneBase.position.copy(at(mid, 0.8));
    levelGroup.add(laneBase);
    for (const side of [-1,1]) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(len,1.5,4),
        new THREE.MeshBasicMaterial({color:0x60efff,toneMapped:false}));
      strip.rotation.y = -heading;
      strip.position.copy(at(mid,1));
      strip.translateZ(side*31);
      levelGroup.add(strip);
    }

    const ux = (b.x - a.x) / (len || 1);
    const uy = (b.y - a.y) / (len || 1);
    for (const [p, dir] of [
      [a, -1],
      [b, 1],
    ] as const) {
      const c = { x: p.x + ux * 35 * dir, y: p.y + uy * 35 * dir };
      const pad = new THREE.Mesh(
        new RoundedBoxGeometry(70, 6, 108, 2, 3), navy);
      pad.rotation.y = -heading;
      pad.position.copy(at(c, 2));
      pad.receiveShadow = true;
      levelGroup.add(pad);
      for (let i=0;i<5;i++) {
        const socket = new THREE.Mesh(new THREE.RingGeometry(8,11,20),
          new THREE.MeshBasicMaterial({color:0x71caff, toneMapped:false}));
        socket.rotation.x = -Math.PI/2;
        socket.position.copy(at(padPosition(level.crossing,i,dir===1),5.5));
        if (dir===1) {
          sockets.push(socket);
          const lift = new THREE.Mesh(new THREE.CylinderGeometry(10,11,1,12),navy);
          lift.position.copy(socket.position);
          lifts.push(lift);
          levelGroup.add(lift);
        }
        levelGroup.add(socket);
      }
    }

    // The thrower: a lit pad with a pointer that follows the aim.
    thrower = new THREE.Group();
    const pad = new THREE.Mesh(
      new THREE.CylinderGeometry(30, 34, 6, 40),
      new THREE.MeshStandardMaterial({ color: 0xf1f4f7, roughness: 0.45, metalness: 0.2 }),
    );
    pad.position.y = 3;
    thrower.add(pad);
    const ringGlow = new THREE.Mesh(
      new THREE.RingGeometry(34, 40, 48),
      new THREE.MeshBasicMaterial({ color: C.sky, transparent: true, opacity: 0.95, depthWrite: false }),
    );
    ringGlow.rotation.x = -Math.PI / 2;
    ringGlow.position.y = 6.5;
    thrower.add(ringGlow);
    const figure = throwerFigure.group;
    figure.position.y = 6;
    figure.scale.setScalar(1.3);
    thrower.add(figure);
    const arrow = new THREE.Mesh(
      new THREE.ConeGeometry(9, 22, 3),
      new THREE.MeshBasicMaterial({ color: 0x1f7fd6 }),
    );
    arrow.rotation.z = -Math.PI / 2;
    arrow.position.set(44, 8, 0);
    throwerArrow = new THREE.Group();
    throwerArrow.add(arrow);
    thrower.add(throwerArrow);
    thrower.position.copy(at(level.thrower));
    levelGroup.add(thrower);

    // Optical scanner, ground projection, light sheet and sweep.
    for (const w of level.watchers) {
      const group = new THREE.Group();
      group.position.copy(at(w));
      group.scale.setScalar(1.5);
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(16, 22, 30, 24),
        new THREE.MeshStandardMaterial({ color: 0xf3f3ef, roughness: 0.35, metalness: 0.15 }),
      );
      base.position.y = 15;
      base.castShadow = true;
      group.add(base);
      const band = new THREE.Mesh(
        new THREE.TorusGeometry(20, 2, 8, 40),
        new THREE.MeshBasicMaterial({ color: C.orange }),
      );
      band.rotation.x = Math.PI / 2;
      band.position.y = 4;
      group.add(band);
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(4, 5, 22, 10),
        new THREE.MeshStandardMaterial({ color: 0x2f3540, metalness: 0.7, roughness: 0.35 }),
      );
      pole.position.y = 34;
      group.add(pole);
      const head = new THREE.Group();
      head.position.y = EYE_HEIGHT - 2;
      head.rotation.z = 0;
      const box = new THREE.Mesh(
        new RoundedBoxGeometry(33, 28, 32, 2, 8),
        new THREE.MeshStandardMaterial({ color: 0x152343, roughness: 0.3, metalness: 0.15 }),
      );
      box.castShadow = true;
      head.add(box);
      const eye = new THREE.Mesh(
        new THREE.CylinderGeometry(12, 12, 8, 20),
        new THREE.MeshStandardMaterial({ color: 0x1b1f27, emissive: C.orange, emissiveIntensity: 1.6, roughness: 0.2 }),
      );
      eye.rotation.z = Math.PI / 2;
      eye.position.x = 18;
      const iris = new THREE.Mesh(new THREE.TorusGeometry(13,2.4,8,32),trim);
      iris.position.x = 22;
      iris.rotation.y = Math.PI / 2;
      const pupil = new THREE.Mesh(new THREE.SphereGeometry(7,12,8),rubber);
      pupil.position.x = 22;
      head.add(iris,pupil);
      head.rotation.z = 0.24;
      head.add(eye);
      const glow = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: haloTex, color: C.orange, transparent: true, opacity: 0.75, depthWrite: false }),
      );
      glow.scale.set(46, 46, 1);
      glow.position.x = 26;
      head.add(glow);
      group.add(head);
      const light = rigLights[rigs.length % RIG_LIGHTS];
      light.intensity = 1.2;
      light.position.copy(at(w, EYE_HEIGHT * 1.5));
      levelGroup.add(group);

      const spill = new THREE.Mesh(new THREE.BufferGeometry(), beamSpillMat);
      spill.renderOrder = 1;
      levelGroup.add(spill);
      const floorMesh = new THREE.Mesh(new THREE.BufferGeometry(), beamFloorMat);
      floorMesh.renderOrder = 2;
      const beam = new THREE.Mesh(new THREE.BufferGeometry(), beamVolumeMat);
      beam.renderOrder = 3;
      const scan = new THREE.Mesh(
        new THREE.CylinderGeometry(1.6, 1.6, 1, 8, 1, true),
        new THREE.MeshBasicMaterial({ color: C.orange, transparent: true, opacity: 0.95 }),
      );
      levelGroup.add(floorMesh, beam, scan);
      rigs.push({ spill, group, head, eye, floor: floorMesh, beam, scan, light, fan: [] });
    }

    scene.add(levelGroup);
  }

  // ---------- Dynamic objects, reused every frame. ----------
  const lineMats: LineMaterial[] = [];
  const makeLine = (color: number, width: number, dashed: boolean, opacity = 1): Line2 => {
    const mat = new LineMaterial({
      color,
      linewidth: width,
      dashed,
      dashSize: 6,
      gapSize: 16,
      transparent: true,
      opacity,
      depthWrite: false,
    });
    lineMats.push(mat);
    const line = new Line2(new LineGeometry(), mat);
    line.frustumCulled = false;
    line.renderOrder = 5;
    line.visible = false;
    scene.add(line);
    return line;
  };
  const trailMat = new LineMaterial({
    linewidth: 6, vertexColors: true, transparent: true, depthWrite: false, depthTest: false,
  });
  lineMats.push(trailMat);
  const trail = new Line2(new LineGeometry(), trailMat);
  trail.frustumCulled = false;
  trail.visible = false;
  trail.renderOrder = 15;
  scene.add(trail);
  // A route has at most six legs. A sampled trail has fewer than 16
  // segments including its contact vertices. Allocate once per line.
  const setLine = (line: Line2, pts: (Vec & { height?: number })[], h: number): void => {
    const n = pts.length - 1;
    line.visible = n > 0;
    if (!line.visible) return;
    const g = line.geometry;
    if (!g.attributes.instanceStart) {
      g.setPositions(new Float32Array(17 * 3));
      if (line.material.dashed) line.computeLineDistances();
      if (line === trail) g.setColors(new Float32Array(17 * 3));
    }
    g.instanceCount = n;
    const a = g.attributes;
    let walked = 0;
    for (let i = 0; i < n; i++) {
      const p = pts[i], q = pts[i + 1];
      a.instanceStart.setXYZ(i, p.x - CX, p.height ?? h, p.y - CZ);
      a.instanceEnd.setXYZ(i, q.x - CX, q.height ?? h, q.y - CZ);
      if (line.material.dashed) {
        a.instanceDistanceStart.setX(i, walked);
        walked += Math.hypot(q.x - p.x, q.y - p.y);
        a.instanceDistanceEnd.setX(i, walked);
      }
      if (line === trail) {
        const s = i / n, e = (i + 1) / n;
        a.instanceColorStart.setXYZ(i, 0.01, 0.08 + 0.84 * s * s, 0.52 + s);
        a.instanceColorEnd.setXYZ(i, 0.01, 0.08 + 0.84 * e * e, 0.52 + e);
      }
    }
    // Each start/end pair shares one interleaved buffer.
    a.instanceStart.needsUpdate = true;
    if (line.material.dashed) a.instanceDistanceStart.needsUpdate = true;
    if (line === trail) a.instanceColorStart.needsUpdate = true;
  };

  const edges = Array.from({ length: THROW.maxBounces }, () => {
    const edge = makeLine(C.amber, 10, false);
    edge.material.depthTest = false;
    edge.renderOrder = 15;
    return edge;
  });

  const capsuleShadow = new THREE.Mesh(
    new THREE.CircleGeometry(28, 24),
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }),
  );
  capsuleShadow.rotation.x = -Math.PI / 2;
  scene.add(capsuleShadow);
  const canister = new THREE.Group();
  const shell = new THREE.Group();
  canister.add(shell);
  {
    // Keep the capsule readable against pale decks and tall near-side walls.
    const rim = new THREE.Mesh(
      new THREE.CapsuleGeometry(12, 16, 4, 16),
      new THREE.MeshBasicMaterial({ color: 0x08264c, side: THREE.BackSide }),
    );
    rim.rotation.z = Math.PI / 2;
    const body = new THREE.Mesh(
      new THREE.CapsuleGeometry(10, 16, 4, 16),
      new THREE.MeshStandardMaterial({ color: C.white, metalness: 0.25, roughness: 0.3 }),
    );
    body.rotation.z = Math.PI / 2;
    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(10.6, 10.6, 12, 16),
      new THREE.MeshStandardMaterial({ color: C.blue, emissive: C.blue, emissiveIntensity: 1.5 }),
    );
    band.rotation.z = Math.PI / 2;
    const stripe = new THREE.Mesh(
      new THREE.CylinderGeometry(11, 11, 5, 16),
      new THREE.MeshBasicMaterial({ color: C.cyan }),
    );
    stripe.rotation.z = Math.PI / 2;
    const collar = new THREE.Mesh(
      new THREE.CylinderGeometry(10, 10, 5, 16),
      new THREE.MeshStandardMaterial({ color: 0x12305c }),
    );
    collar.rotation.z = Math.PI / 2;
    collar.position.x = 11;
    shell.add(rim, body, band, stripe, collar);
    for (const [i, mesh] of [rim, body, band, stripe, collar].entries()) {
      mesh.material.transparent = true;
      mesh.material.depthTest = false;
      mesh.material.depthWrite = false;
      mesh.renderOrder = 16 + i;
    }
    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: haloTex, color: C.cyan, transparent: true, opacity: 0.55, depthWrite: false }),
    );
    halo.scale.set(70, 70, 1);
    canister.add(halo);
  }
  const canisterLight = new THREE.PointLight(C.cyan, 0, 380, 1.4);
  // In the scene, not on the canister: a light that appears with the throw would change the light count.
  scene.add(canisterLight);
  canister.visible = false;
  scene.add(canister);

  // All lobes share one shader. No per-throw materials or scene lights.
  const centres = Array.from({length:3}, () => new THREE.Vector4());
  const hits = Array.from({length:8}, () => new THREE.Vector3());
  // One small periodic vector field. Hardware interpolation blends the
  // lattice, so the folds stay fixed to the smoke when the camera orbits.
  const wind = new Uint8Array(32 ** 3 * 4);
  let seed = 927;
  for (let i=0; i<wind.length; i++) {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    wind[i] = seed >>> 24;
  }
  const field = new THREE.Data3DTexture(wind,32,32,32);
  field.wrapS = field.wrapT = field.wrapR = THREE.RepeatWrapping;
  field.minFilter = field.magFilter = THREE.LinearFilter;
  field.needsUpdate = true;
  const plume = new THREE.ShaderMaterial({
    uniforms: { dusk, field:{value:field}, centres:{value:centres}, hits:{value:hits}, radius:{value:1}, age:{value:0} },
    vertexShader: `
      uniform highp sampler3D field;
      uniform float age;
      varying vec3 world, norm;
      void main() {
        vec3 p = position;
        vec3 flow = p*.112 + vec3(.23, .48-age*.009, .17);
        vec2 fold = texture(field,flow).rg - .5;
        float fine = texture(field,flow*2.25).x - .5;
        p *= .967 + .22*fold.x + .16*fold.y + .09*fine;
        world = (modelMatrix * vec4(p,1.)).xyz;
        norm = normalize(mat3(modelMatrix)*normal);
        gl_Position = projectionMatrix * viewMatrix * vec4(world,1.);
      }`,
    fragmentShader: `
      uniform highp sampler3D field;
      uniform vec3 hits[8];
      uniform vec4 centres[3];
      uniform float radius, age, dusk;
      varying vec3 world, norm;
      void main() {
        vec3 view = normalize(cameraPosition-world);
        vec3 p = (world - centres[0].xyz)/radius;
        vec3 flow = p*.18 - vec3(.005,.012,.002)*age;
        vec3 roll = texture(field,flow).xyz - .5;
        vec3 wisps = texture(field,flow*2.66+.07*roll).xyz - .5;
        vec3 grain = texture(field,flow*7.8+.11*wisps).xyz - .5;
        vec3 eddy = roll + .54*wisps + .24*grain;
        vec3 n = normalize(norm + eddy*.94);
        float height = world.y/radius;
        float sun = dot(n,normalize(vec3(-.55,.88,-.35)));
        float rim = pow(max(0.,1.-abs(dot(n,view))),2.7);
        float shadow = smoothstep(.22,1.22,height);
        float occlusion = 0.;
        for(int i=0;i<3;i++){
          vec3 d = centres[i].xyz-world;
          float separation = (length(d)-centres[i].w)/radius;
          occlusion += max(0.,dot(n,normalize(d))+.36) * (1.-smoothstep(0.,.47,separation));
        }
        float light = smoothstep(-.73,1.17,sun*.53+shadow*.58+.32*eddy.y+.055);
        light *= .77+.23*shadow;
        light = max(.055,light-.21*occlusion);
        vec3 color = mix(vec3(.02,.05,.26),vec3(.15,.47,1.),smoothstep(.0,.58,light));
        color = mix(color,vec3(1.,.975,.91),smoothstep(.29,1.05,light));
        color += vec3(.10,.24,.34)*rim;
        if (dusk > .5) {
          color = mix(vec3(.045,.018,.23),vec3(.36,.31,.97),smoothstep(.0,.55,light));
          color = mix(color,vec3(1.,.87,.72),smoothstep(.35,.92,light));
          color += vec3(.53,.24,.16)*rim;
        }
        float fire = 0.;
        for(int i=0;i<8;i++) {
          vec3 delta = (world-hits[i])/radius;
          fire = max(fire, exp(-12.*dot(delta,delta)));
        }
        color = mix(color,vec3(1.,.24,.024)+vec3(1.,.52,.1)*fire,
                    min(.94,fire*(1.32+eddy.x))*smoothstep(.15,.36,age));
        gl_FragColor = vec4(color,1.);
        #include <colorspace_fragment>
      }`
  });
  const puffGeo = new THREE.SphereGeometry(1,36,24);
  const puffMeshes = Array.from({length:27}, () => {
    const m = new THREE.Mesh(puffGeo,plume);
    m.castShadow = true;
    scene.add(m);
    return m;
  });
  const pulse = new THREE.Sprite(new THREE.SpriteMaterial({
    map:haloTex, color:0x39efff, transparent:true, depthWrite:false, blending:THREE.AdditiveBlending,
  }));
  pulse.renderOrder = 24;
  scene.add(pulse);
  const footprint = new THREE.Mesh(new THREE.RingGeometry(0.965,1,96),
    new THREE.MeshBasicMaterial({color:0x26fbff,transparent:true,toneMapped:false,depthWrite:false}));
  footprint.rotation.x = -Math.PI/2;
  footprint.renderOrder = 7;
  scene.add(footprint);
  const contactLights = hits.map(() => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({map:haloTex, color:0xff8a23,
      transparent:true,depthWrite:false,depthTest:true,toneMapped:false}));
    sprite.renderOrder = 8;
    scene.add(sprite);
    return sprite;
  });
  let litCloud: Cloud | undefined;
  const smokeSprites: THREE.Sprite[] = [];
  const smokeShadow = new THREE.Mesh(
    new THREE.CircleGeometry(1, 48),
    new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }),
  );
  smokeShadow.rotation.x = -Math.PI / 2;
  smokeShadow.visible = false;
  scene.add(smokeShadow);
  const ensureSmoke = (n: number): void => {
    while (smokeSprites.length < n) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: smokeTex[smokeSprites.length % 2],
          transparent: true,
          depthWrite: false,
          color: 0xffffff,
        }),
      );
      s.renderOrder = 6;
      s.visible = false;
      scene.add(s);
      smokeSprites.push(s);
    }
  };

  // Render the couriers in a second depth layer. Keep self-occlusion and
  // depth between runners, including inside the blocking volume.
  let depthCleared = false;
  const runners: { fig: Figurine; shadow: THREE.Mesh; halo: THREE.Mesh }[] = [];
  const runnerScale = 0.92;
  for (let i = 0; i < 5; i++) {
    const fig = makeFigurine(true, i);
    fig.group.traverse(node => {
      if (node instanceof THREE.Mesh) node.onBeforeRender = () => {
        if (!depthCleared) { renderer.clearDepth(); depthCleared = true; }
      };
    });
    fig.group.scale.setScalar(runnerScale);
    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(22, 24),
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    const halo = new THREE.Mesh(
      new THREE.RingGeometry(24, 30, 40),
      new THREE.MeshBasicMaterial({ color: C.coral, transparent: true, opacity: 0.55, depthWrite: false }),
    );
    halo.rotation.x = -Math.PI / 2;
    scene.add(shadow, halo, fig.group);
    runners.push({ fig, shadow, halo });
  }

  const spotTags = Array.from({ length: 5 }, () => {
    const d = document.createElement('div');
    d.className = 'world-spotted';
    d.textContent = 'OUT';
    d.hidden = true;
    canvas.parentElement?.appendChild(d);
    return d;
  });
  // Particles and rings from the game's effect lists.
  // Streaks share one draw call. Five contacts is the maximum per throw.
  const sparks = new THREE.InstancedMesh(
    new THREE.OctahedronGeometry(1),
    new THREE.MeshBasicMaterial({ color: 0xffa21d, transparent: true, depthWrite: false, depthTest: false }),
    14 * THROW.maxBounces,
  );
  sparks.frustumCulled = false;
  sparks.renderOrder = 15;
  const spark = new THREE.Object3D();
  scene.add(sparks);
  const partGeo = new THREE.BufferGeometry();
  const particlePositions = new THREE.BufferAttribute(new Float32Array(256 * 3), 3);
  const particleColors = new THREE.BufferAttribute(new Float32Array(256 * 3), 3);
  partGeo.setAttribute('position', particlePositions);
  partGeo.setAttribute('color', particleColors);
  const parts = new THREE.Points(
    partGeo,
    new THREE.PointsMaterial({ size: 16, vertexColors: true, transparent: true, depthWrite: false, map: haloTex }),
  );
  parts.frustumCulled = false;
  parts.material.blending = THREE.AdditiveBlending;
  parts.renderOrder = 9;
  scene.add(parts);
  const ringGeo = new THREE.RingGeometry(0.9, 1, 64);
  const ringPool: THREE.Mesh[] = [];

  function ensureRings(count: number) {
    while (ringPool.length < count) {
      const m = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      m.rotation.x = -Math.PI / 2;
      scene.add(m);
      ringPool.push(m);
    }
  }

  // ---------- Helpers ----------
  const tmpColor = new THREE.Color();
  const raycaster = new THREE.Raycaster();
  const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  let cssW = 1600;
  let cssH = 900;

  function project(p: Vec, h = 0): { x: number; y: number } {
    const v = at(p, h).project(camera);
    return { x: ((v.x + 1) / 2) * cssW, y: ((1 - v.y) / 2) * cssH };
  }

  function setFan(mesh: THREE.Mesh, origin: Vec, pts: Vec[], height: number, volume: boolean, edgeFade = 0.08): void {
    const n = pts.length;
    const g = mesh.geometry;
    const init = !g.attributes.position;
    if (init) g.setAttribute('position',new THREE.BufferAttribute(new Float32Array((n+1)*3),3));
    const pos = g.attributes.position.array;
    pos[0] = origin.x - CX;
    pos[1] = height;
    pos[2] = origin.y - CZ;
    for (let i = 0; i < n; i++) {
      pos[(i + 1) * 3] = pts[i].x - CX;
      pos[(i + 1) * 3 + 1] = volume ? 2.5 : 2;
      pos[(i + 1) * 3 + 2] = pts[i].y - CZ;
    }
    g.attributes.position.needsUpdate = true;
    mesh.frustumCulled = false;
    if (!init) return;
    const idx: number[] = [];
    for (let i = 1; i < n; i++) idx.push(0, i, i + 1);
    if (volume || mesh.material === beamSpillMat) {
      const fade = new Float32Array(n + 1);
      fade[0] = 1;
      for (let i = 1; i <= n; i++) fade[i] = edgeFade;
      g.setAttribute('fade', new THREE.BufferAttribute(fade, 1));
    }
    g.setIndex(idx);
    g.computeBoundingSphere();
  }

  /** The clouds that block light right now: the real cloud, or the marker preview while charging. */
  function activeClouds(state: GameState): Cloud[] {
    if (state.resolution) return [state.resolution.cloud];
    if (state.phase === 'aim' && state.charging && state.live) return [{ center: state.marker, radius: state.level.cloudRadius }];
    return [];
  }

  function updateWatchers(state: GameState): void {
    const level = state.level;
    const clouds = activeClouds(state);
    const wake = arrival(state,0.36,0.42);

    beamSpillMat.uniforms.strength.value = 0.13*wake;
    beamFloorMat.opacity = 0.46 * wake;
    beamVolumeMat.uniforms.strength.value = 0.48 * wake;
    level.watchers.forEach((w, i) => {
      const rig = rigs[i];
      if (!rig) return;
      // The camera watches exactly the scored stretch of the crossing, through the same sample points the score uses.
      // No margin and no light on the safe pads, so a beam on the lane always means a sight line that counts.

      const coverage = state.resolution?.coverage ?? state.live ?? state.baseline;
      if (coverage !== rig.coverage) {
        rig.coverage = coverage;
        const count = state.samples.length;
        const scored = coverage.lines.slice(i * count, (i + 1) * count);
        rig.fan = sampleFan(w, state.samples, state.walls, clouds, 1900, 3, scored);
        setFan(rig.spill, w, rig.fan, 0.4, false, 0);
        setFan(rig.floor, w, rig.fan, 1.8, false);
        setFan(rig.beam, w, rig.fan, EYE_HEIGHT*1.25, true);
      }
      const pts = rig.fan;
      rig.head.rotation.x = (1-wake)*1.2;
      rig.group.scale.setScalar(1.25*arrival(state,0.16,0.45));
      rig.light.intensity = 34*wake;

      // Scanning laser sweeps across the fan; the head turns to follow it.
      const s = 0.5 + 0.5 * Math.sin(state.clock * 1.7 + i * 2.1);
      const target = pts[Math.min(pts.length - 1, Math.floor(s * (pts.length - 1)))];
      const from = at(w, EYE_HEIGHT*1.25);
      const to = at(target, 2.5);
      const dir = new THREE.Vector3().subVectors(to, from);
      const len = dir.length();
      rig.scan.position.copy(from).addScaledVector(dir, 0.5);
      rig.scan.scale.set(1, len, 1);
      rig.scan.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      rig.scan.visible = wake > 0.2 && (state.phase === 'aim' || state.phase === 'intro' || state.phase === 'attract');
      rig.head.rotation.y = -Math.atan2(target.y - w.y, target.x - w.x);
      const pulse = 0.75 + 0.25 * Math.sin(state.clock * 6 + i);
      (rig.eye.material as THREE.MeshStandardMaterial).emissiveIntensity = (1.2 + pulse)*wake;
    });
  }

  function updateAim(state: GameState, reduced: boolean): void {
    const aiming = state.phase === 'aim';

    if (thrower && throwerArrow) {
      const push = reduced ? 0 : followThrough(state);
      const t = state.level.thrower;
      const aimAngle = Math.atan2(state.aim.y - t.y, state.aim.x - t.x);
      throwerArrow.rotation.y = -aimAngle;
      const pull = state.charging ? 0.35 + 0.65 * state.charge / Math.max(1, state.preview.length) : 0;
      // Duck the pitcher back into the launcher before the squad runs.
      const sink = state.phase === 'reveal' ? smooth(state.phaseTime / 0.35) : Number(!!state.resolution);
      throwerFigure.group.scale.setScalar(1.3 * (1-sink));
      throwerFigure.group.visible = sink < 1;
      throwerFigure.group.rotation.y = -aimAngle;
      throwerFigure.group.position.y = 6 + push*12;
      throwerFigure.body.rotation.z = pull*.35 - push*.57;
      throwerFigure.body.scale.y = 1 - pull*.18 + push*.12;
      throwerFigure.arms[0].rotation.z = -pull*1.55 + push*1.78;
      throwerFigure.arms[1].rotation.z = pull*.85 - push*1.48;
      throwerArrow.visible = aiming || state.phase === 'intro';
    }
  }

  function updateCanister(state: GameState): void {
    const flight = state.flight;
    const flying = state.phase === 'flight' && !!flight;
    const landing = !!flight && state.phase === 'reveal' && state.phaseTime < 0.1;
    canister.visible = capsuleShadow.visible = flying || landing;
    trail.visible = false;
    canisterLight.intensity = flying ? 44 : landing ? 920*(1-state.phaseTime*10) : 0;
    edges.forEach((edge, i) => {
      const hit = flight?.impacts[i];
      edge.visible = false;
      if (!flight || !hit || (!flying && state.phase !== 'reveal')) return;
      const age = state.phaseTime + (flying ? 0 : flight.duration) - hit.at;
      if (age < 0 || age >= EDGE_SECONDS) return;
      setLine(edge, hit.edge, 12);
      edge.material.opacity = 1 - age / EDGE_SECONDS;
    });
    if ((!flying && !landing) || !flight) return;
    const { point, hop, spin, axis, squeeze } = flightPose(flight, landing ? flight.duration : state.phaseTime);
    canister.position.copy(at(point, 11 + hop));
    canisterLight.position.copy(canister.position);
    canister.rotation.y = -axis;
    canister.scale.set(1 - squeeze * 0.28, 1 + squeeze * 0.14, 1 + squeeze * 0.22);
    shell.rotation.set(spin*0.83, axis - spin, Math.sin(spin*1.3)*0.86);
    shell.scale.setScalar(1.35);
    capsuleShadow.position.copy(at(point, 1));
    capsuleShadow.scale.setScalar(1 - hop * 0.006);
    capsuleShadow.material.opacity = 0.97 - hop * 0.004;
    if (landing) {
      canister.scale.y = 1 - 0.76 * smooth(state.phaseTime/0.05);
      return;
    }
    const pts = flightTrail(flight, state.phaseTime).map(p => ({ ...p.point, height: 11 + p.hop }));
    trailMat.opacity = Math.min(0.94, pts.length * 0.16);
    setLine(trail, pts, 11);
  }

  function updateSmoke(state: GameState): void {
    const cloud = state.resolution?.cloud;
    pulse.visible = false;
    footprint.visible = smokeShadow.visible = !!cloud;
    for (const p of [...puffMeshes,...smokeSprites,...contactLights]) p.visible = false;
    if (!cloud || !state.resolution) return;
    const age = state.phase === 'reveal' ? state.phaseTime : TIMING.reveal + state.phaseTime;
    const { center, radius:r } = cloud;
    const density = smokeScale(age);
    footprint.position.copy(at(center,3));
    footprint.scale.setScalar(r);
    smokeShadow.visible = density > 0;
    if (!density) return;
    if (age < 0.2) {
      pulse.visible = true;
      pulse.position.copy(at(center,20));
      pulse.scale.setScalar(84+age*510);
      pulse.material.opacity = 1-smooth((age-0.055)/0.145);
    }
    if (litCloud !== cloud) {
      litCloud = cloud;
      const points = contacts(state.resolution.coverage);
      hits.forEach((v,i) => v.copy(points[i] ? at(points[i], 0.19*r) : new THREE.Vector3(0,-9999,0)));
    }
    plume.uniforms.radius.value = r;
    plume.uniforms.age.value = age;
    contactLights.forEach((sprite,i) => {
      sprite.visible = hits[i].y > 0 && age > 0.15;
      sprite.position.copy(hits[i]);
      sprite.position.y = 5;
      sprite.scale.setScalar(0.31*r*(1+0.09*Math.sin(age*9+i)));
      sprite.material.opacity = smooth((age-0.15)/0.22)*0.44*density;
    });
    smokeShadow.scale.setScalar(r*1.26*smooth(age/0.22)*density);
    smokeShadow.position.copy(at(center,2));
    ensureSmoke(state.puffs.length);
    state.puffs.forEach((p,i) => {
      const lobe = billow(p,i,r,age,state.clock);
      const m = puffMeshes[i];
      if (i<3) centres[i].set(center.x-CX+lobe.x,lobe.h,center.y-CZ+lobe.y,lobe.r);
      if (lobe.r < 0.1) return;
      m.visible = true;
      m.position.copy(at(center,lobe.h));
      m.position.x += lobe.x;
      m.position.z += lobe.y;
      m.scale.setScalar(lobe.r);
      m.rotation.set(p.angle, p.phase+p.spin*age, i);
      const mist = smokeSprites[i];
      mist.visible = true;
      mist.position.copy(m.position);
      // Draw a soft fringe across the lit surface and over the hard
      // intersections of neighbouring lobes. Let scenery occlude it.
      mist.position.lerp(camera.position, 1.25*lobe.r/camera.position.distanceTo(m.position));
      mist.scale.setScalar(lobe.r*(i<3 ? 2.73 : 2.54));
      mist.material.opacity = i<3 ? 0.32 : 0.26;
      mist.material.rotation = p.angle + p.spin*age;
    });
  }

  // One red "seen by" line per runner, from the watcher that spotted them through the gap.
  const seenLines: Line2[] = [];
  for (let i = 0; i < 5; i++) {
    const l = makeLine(C.coral, 5, false, 0.95);
    (l.material as LineMaterial).depthTest = false;
    l.renderOrder = 10;
    seenLines.push(l);
  }
  // The tag itself: a short, thick orange bolt from the camera to the runner it caught.
  const boltLines: Line2[] = [];
  for (let i = 0; i < 5; i++) {
    const l = makeLine(C.orange, 12, false, 1);
    (l.material as LineMaterial).depthTest = false;
    l.renderOrder = 11;
    boltLines.push(l);
  }

  function updateRunners(state: GameState, hero: boolean, reduced: boolean): void {
    const photo = reduced || hero ? 0 : finalePush(state);
    const poses = squadPoses(state);
    poses.forEach((p, i) => {
      const line = seenLines[i];
      const bolt = boltLines[i];
      line.visible = false;
      bolt.visible = false;
      const since = p.sinceSpotted;
      if (p.exposure) {
        const seer = p.exposure.from;
        setLine(line, [seer, p], EYE_HEIGHT * 0.6);
        (line.material as LineMaterial).opacity = since < 0.2 ? 0 : 0.35 + 0.2 * Math.sin(state.clock * 10);
        if (since < 0.2) {
          setLine(bolt, [seer, p], EYE_HEIGHT * 0.6);
          const k = since / 0.2;
          (bolt.material as LineMaterial).linewidth = 14 - 9 * k;
          (bolt.material as LineMaterial).opacity = 1 - k * k;
        }
      }
      const r = runners[i];
      const show = state.phase !== 'summary' && state.phase !== 'attract';
      r.fig.group.visible = show;
      // Tagged out: the figurine is knocked backwards, lands flat with one small bounce and stays down.
      sockets[i].material.color.set(p.arrived ? C.mint : 0x639ddf);
      // Lift the far row vertically on its actual sockets. The scoring
      // position in the ground plane never changes.
      const cameraSide = Math.sign((camera.position.z - (p.y-CZ))*Math.cos(p.heading)
        - (camera.position.x - (p.x-CX))*Math.sin(p.heading));
      const side = [-1,1,-2,0,2][i] * cameraSide;
      const raised = p.arrived && state.resolution && !hero && camera.position.y < 1200
        ? smooth((state.phase === 'result' ? 1 : state.phaseTime-state.resolution.runners[i].eventAt)/0.23)
          * (2-side) * 15 : 0;
      const lift = lifts[i];
      lift.visible = raised > 0;
      lift.position.y = 5+raised/2;
      lift.scale.y = raised;
      sockets[i].position.y = 5.6 + raised;
      const fall = p.tumble;
      const drop = fall * fall;
      const settle = since > 0.34 ? Math.max(0, 1 - (since - 0.34) / 0.25) * Math.abs(Math.sin((since - 0.34) * 22)) * 0.12 : 0;
      const tip = drop * 1.5 - settle;
      const stride = p.stride;
      const bob = Math.abs(stride) * 4;
      const dropIn = 1-arrival(state,0.22+i*0.065,0.44);
      r.fig.group.position.copy(at(p, (p.running || p.spotted ? 1 : 5) + raised + p.hop + bob + 134*dropIn));
      r.fig.head.rotation.y = p.glance + (hero ? 0.44 : 0);
      const wave = photo * Math.sin(state.clock*12-i*1.6);
      r.fig.head.rotation.z = p.spotted ? 0.32 : p.cheer*0.22 + wave*0.11;
      const blink = (state.clock+i*0.46+0.8)%3.1;
      r.fig.chin.position.y = -3.5 - p.cheer - photo*1.5;
      r.fig.tail.rotation.z = -0.32 + stride*0.32;
      r.fig.plume.rotation.z = -0.68 + stride*0.2 + p.cheer*0.22;
      for (const eye of r.fig.eyes) {
        eye.scale.y = p.spotted || blink < 0.09 ? 0.45 : 2.75;
        eye.rotation.x = p.cheer*0.22*Math.sign(eye.position.z);
      }
      r.fig.body.rotation.x = p.spotted ? Math.sin(fall*Math.PI)*1.36 : p.cheer*(2-i)*0.11;
      r.fig.body.scale.y = 1 - 0.18 * p.ready + (i<2 ? -0.08 : 0.055)*p.cheer;
      const turn = Math.atan2(camera.position.z - r.fig.group.position.z, camera.position.x - r.fig.group.position.x) - p.heading;
      const greeting = Math.atan2(Math.sin(turn),Math.cos(turn))*Math.min(1,p.cheer);
      r.fig.group.rotation.set(0,-p.heading-greeting,0);
      // Lean into the run; when tagged, rotate back about the feet and lift so the body rests on the floor.
      r.fig.body.rotation.z = since < 0 ? (p.running ? -0.26 : -p.ready * 0.21) + stride * 0.06 : tip;
      r.fig.body.position.set(since < 0 ? 0 : -drop * 6, since < 0 ? 0 : drop * 7.5, 0);
      r.fig.legs[0].rotation.z = stride * 0.8;
      r.fig.legs[1].rotation.z = -stride * 0.8;
      r.fig.arms[0].rotation.z = -stride * 0.9 + (since >= 0 ? -drop * 1.2 : p.hop * 0.08);
      r.fig.arms[1].rotation.z = stride * 0.9 + (since >= 0 ? -drop * 1.2 : p.hop * 0.08);
      r.fig.arms[0].rotation.x = -0.18 - p.cheer * (i%2 ? 1.1 : 2.15) - wave*0.47;
      r.fig.arms[1].rotation.x = 0.18 + p.cheer * (i%3 ? 2.12 : 0.95) - wave*0.47;
      r.fig.mist.value.set(p.cover === 'inside' ? 1 : p.cover === 'behind' ? 0.6 : 0, state.clock * 4);
      r.fig.down.color.set(p.spotted ? 0xff5265 : 0xffb22b);
      r.fig.scarf.color.set(p.spotted ? 0xa61a43 : p.arrived ? 0x00b984 : 0x1260bf);
      r.fig.crest.color.set(p.spotted ? 0xff9c9f : CRESTS[i]);
      r.shadow.visible = show && p.cover !== 'inside';
      (r.shadow.material as THREE.MeshBasicMaterial).opacity = p.cover === 'behind' ? 0.28 : 0.72;
      r.shadow.position.copy(at({ x: p.x + 3, y: p.y + 4 }, p.running || p.spotted ? 2.5 : 6+raised));
      // A coral shock ring spreads from the hit and fades to a faint mark under the fallen runner.
      const exposed = p.running && p.cover === 'exposed';
      r.halo.visible = show && (exposed || p.spotted || p.last || p.arrived);
      const haloMat = r.halo.material as THREE.MeshBasicMaterial;
      haloMat.color.set(p.spotted ? C.coral : exposed ? C.orange : p.last ? C.white : C.mint);
      haloMat.depthTest = false;
      r.halo.renderOrder = 8;
      r.halo.position.copy(at(p, 1+raised));
      const ringK = since < 0 ? 0 : Math.min(1, since / 0.3);
      r.halo.scale.setScalar(0.5 + 1.1 * (1 - Math.pow(1 - ringK, 3)));
      haloMat.opacity = p.last ? 0.92 : p.arrived ? 0.65 : 0.75 - 0.5 * ringK;
      if (exposed || p.last || p.arrived) r.halo.scale.setScalar(exposed ? 0.67 : p.last ? 1.2 : 0.54);
      const tagEl = spotTags[i];
      tagEl.hidden = !p.outLabel;
      if (!tagEl.hidden) {
        const sp = project(p, 28);
        sp.y = Math.max(cssH*0.20,sp.y - cssH*0.15);
        tagEl.style.left = `${sp.x}px`;
        tagEl.style.top = `${sp.y}px`;
      }
    });
  }

  function updateEffects(state: GameState): void {
    sparks.count = 0;
    let count = 0;
    for (const p of state.particles) {
      const life = Math.max(0, p.life / p.max);
      if (p.spark) {
        spark.rotation.y = -Math.atan2(p.vy, p.vx);
        spark.position.set(p.x - CX + 0.015 * p.vx, 15 + (1 - life) * 32, p.y - CZ + 0.015 * p.vy);
        spark.scale.set(14 * life, 3 * life, 3 * life);
        spark.updateMatrix();
        sparks.setMatrixAt(sparks.count++, spark.matrix);
      } else if (count < particlePositions.count) {
        particlePositions.setXYZ(count, p.x - CX, 14 + (1 - life) * 46, p.y - CZ);
        tmpColor.setStyle(p.color).multiplyScalar(life);
        particleColors.setXYZ(count++, tmpColor.r, tmpColor.g, tmpColor.b);
      }
    }
    sparks.visible = sparks.count > 0;
    if (sparks.visible) sparks.instanceMatrix.needsUpdate = true;
    partGeo.setDrawRange(0, count);
    particlePositions.needsUpdate = particleColors.needsUpdate = true;

    ensureRings(state.rings.length);
    ringPool.forEach((m, i) => {
      const r = state.rings[i];
      m.visible = !!r;
      if (!r) return;
      const k = 1 - r.life / r.max;
      const radius = r.from + (r.to - r.from) * easeOutCubic(k);
      m.scale.set(radius, radius, 1);
      m.position.copy(at({ x: r.x, y: r.y }, 2));
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.color.setStyle(r.color);
      mat.opacity = (1 - k) * 0.9;
    });
    flashLight.intensity = state.flash * 4;
  }

  // Exercise first-use draw paths once behind the title. Merely
  // compiling materials leaves driver work until the first draw on some GPUs.
  let warmed = false;
  function warmEffects() {
    ensureSmoke(puffMeshes.length);
    ensureRings(THROW.maxBounces + 1);
    // Make the driver draw more than a subpixel triangle in each pass.
    for (const ring of ringPool) ring.scale.setScalar(36);
    puffMeshes[0].scale.setScalar(70);
    puffMeshes[0].position.y = 55;
    plume.uniforms.radius.value = 70;
    for (const sprite of smokeSprites.slice(0,2)) {
      sprite.visible = true;
      sprite.scale.setScalar(160);
      sprite.position.y = 100;
    }
    const sample = [{x:CX,y:CZ},{x:CX+30,y:CZ}];
    for (const line of [trail,...edges,...seenLines,...boltLines]) setLine(line,sample,5);
    canister.visible = sparks.visible = true;
    sparks.count = 1;
    renderer.render(scene,camera);
    warmed = true;
  }

  return {
    canvas,
    texturesReady,
    resize(width, height, dpr) {
      cssW = width;
      cssH = height;
      dpr = Math.min(dpr,1680/width);
      renderer.setPixelRatio(dpr);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      for (const m of lineMats) m.resolution.set(width * dpr, height * dpr);
    },
    render(state, reduced=false, hero=false) {
      if (state.level.id !== levelId) {
        buildLevel(state.level);
        shadowTime = -Infinity;
      }
      if (!warmed) warmEffects();
      dusk.value = state.pro ? 1 : 0;
      scene.background = state.pro ? evening : skyTex;
      railMat.emissive.set(state.pro ? 0xffa327 : 0);
      accent.color.set(state.pro ? 0xffbd2b : C.cyan);
      deckTrim.color.set(state.pro ? 0xffba22 : 0xc9e3f8);
      moon.color.set(state.pro ? 0xffcd99 : state.roundIndex < 2 ? 0xffefdc : 0xeff7ff);
      skyLight.color.set(state.pro ? 0xd8ddff : 0xc9e8ff);
      sea.material.color.set(state.pro ? 0xffffff : 0xb2daff);
      sea.position.x = reduced ? 0 : Math.sin(state.clock*0.06)*270;
      skyTex.offset.x = reduced ? 0.09 : 0.09+0.064*Math.sin(state.clock*0.17);
      shells.forEach((shell,i) => shell.scale.y = Math.max(0.001,arrival(state,i*0.075,0.49)));
      if (laneMesh) {
        (laneMesh.material as THREE.MeshBasicMaterial).opacity = arrival(state,0.52,0.39);
        const map = (laneMesh.material as THREE.MeshBasicMaterial).map;
        if (map) map.offset.x = -state.clock * 0.9;
      }
      drones.forEach((d, i) => {
        const base = d.userData.base as THREE.Vector3;
        // Slow and small: the throw, the beams and the smoke own the screen.
        d.position.set(base.x + Math.sin(state.clock * 0.12 + i * 2) * 22, base.y + Math.sin(state.clock * 0.8 + i) * 4, base.z);
        d.rotation.y = Math.sin(state.clock * 0.15 + i) * 0.3;
      });
      updateCamera(state,reduced,hero);
      updateWatchers(state);
      updateAim(state,reduced);
      updateCanister(state);
      updateSmoke(state);
      updateRunners(state,hero,reduced);
      depthCleared = false;
      updateEffects(state);
      if (reduced) flashLight.intensity = 0;
      const active = state.phase === 'intro' || state.phase === 'flight' || state.charging ||
        (state.phase === 'reveal' && (state.phaseTime < .45 || state.phaseTime > TIMING.reveal - .45));
      const interval = state.phase === 'reveal' ? 1/30 : 1/15;
      if (active || state.phase !== shadowPhase || state.clock < shadowTime ||
          state.clock - shadowTime >= interval - .001) {
        renderer.shadowMap.needsUpdate = true;
        shadowTime = state.clock;
        shadowPhase = state.phase;
      }
      renderer.render(scene,camera);
      if (retired.length) {
        for (const old of retired) disposeGroup(old.group, old.textures);
        retired.length = 0;
      }
    },
    screenToWorld(clientX, clientY) {
      const box = canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((clientX - box.left) / box.width) * 2 - 1, -((clientY - box.top) / box.height) * 2 + 1);
      // Aim against the resting camera, so a shake or fly-in never moves the aim point.
      const still = camera.clone();
      rest(still);
      raycaster.setFromCamera(ndc, still);
      const hit = new THREE.Vector3();
      if (!raycaster.ray.intersectPlane(ground, hit)) return null;
      return { x: hit.x + CX, y: hit.z + CZ };
    },
    project,
    stats() {
      return {
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        programs: renderer.info.programs?.length ?? 0,
      };
    },
    dispose() {
      spotTags.forEach((d) => d.remove());
      field.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
