// Thyroid: the follicles, the wall that makes and takes back the store, and the giant protein that carries the hormone.
import * as THREE from 'three/webgpu';
import { mix, vec3, smoothstep } from 'three/tsl';
import type { Site } from '../sites';
import type { Kit, LevelDef } from '../engine/stage';
import type { N, Part } from '../engine/look';
import { surround, jitter } from '../engine/props';
import { rand } from './molecules';
/** Ids match src/micro/bake/scenes/thyroid.ts. The store (colloid) is a clear amber jelly in life. */
const P: Record<number, Part> = { 0: { c: 0xdba595, r: 0.36, t: 0.76, d: 0.42, v: 0.28 }, 1: { c: 0x6a4a8a, r: 0.42, t: 0.5, d: 0.45, v: 0.35 }, 2: { c: 0xd68f3e, r: 0.16, t: 0.95, d: 0.35, g: 1.25, v: 0.12 }, 3: { c: 0xe2c8b6, r: 0.4, t: 0.7, d: 0.55, v: 0.3 }, 4: { c: 0xd07c6c, r: 0.34, t: 0.75, d: 0.35 }, 5: { c: 0x8a1d15, r: 0.42, t: 0.6, d: 0.5, g: 0.5 }, 6: { c: 0xe2d0bc, r: 0.38, t: 0.7, d: 0.5, v: 0.25 }, 7: { c: 0xdcb49c, r: 0.36, t: 0.75, d: 0.4 }, 8: { c: 0xe8c4b2, r: 0.32, t: 0.78, d: 0.25 }, 9: { c: 0xe6bca8, r: 0.32, t: 0.78, d: 0.2 }, 10: { c: 0xd99a4a, r: 0.22, t: 0.85, d: 0.25, g: 1 }, 11: { c: 0xb05c40, r: 0.36, t: 0.62, d: 0.25 }, 12: { c: 0xc9a0a4, r: 0.36, t: 0.7, d: 0.25 }, 13: { c: 0xe6d6b8, r: 0.38, t: 0.65, d: 0.3 }, 14: { c: 0xb89ab8, r: 0.38, t: 0.7, d: 0.4 }, 15: { c: 0xb8806c, r: 0.42, t: 0.7, d: 0.6 }, 16: { c: 0x8f5f7c, r: 0.32, t: 0.6, d: 0.2 }, 17: { c: 0xe0a070, r: 0.3, t: 0.88, d: 0.5, g: 0.9, v: 0.2 }, 18: { c: 0xd8968a, r: 0.32, t: 0.72, d: 0.5, v: 0.2 } };
/** Where the bake put the close-up (its export SPOT). */
const SP: [number, number] = [-116, -415];
const tint = (m: N, is: any): N => mix(vec3(1), mix(vec3(1.45, 1.3, 1.2), vec3(0.75, 0.65, 0.82), smoothstep(0.2, 0.95, m.y)), is(1)).mul(mix(vec3(1), mix(vec3(0.88, 0.86, 0.88), vec3(1.08, 1.05, 1.03), m.y), is(0, 3, 6))).mul(mix(vec3(1), mix(vec3(0.86, 0.8, 0.74), vec3(1.12, 1.1, 1.06), m.y), is(2)));
const TG: Record<number, Part> = { 0: { c: 0xcf9a5c, r: 0.4, t: 0.5, d: 0.12, f: 0.3 }, 1: { c: 0xa9786a, r: 0.4, t: 0.5, d: 0.12, f: 0.3 }, 2: { c: 0xf6e7b0, r: 0.3, t: 0.4, d: 0.05, f: 0.4 } };
const levels: LevelDef[] = [
  { id: 'thyroid.block', unitM: 1e-6, hide: [4.4e-6, 2.8e-6], async build(k: Kit) { await k.mesh('thyroid', 'block', P, { tintV: tint } as any); surround(k, { sides: 130, size: 12000, hole: { x: 777, back: 46, bottom: 968 }, color: 0xb8604e, part: { r: 0.2, t: 0.85, d: 0.5, g: 1.2 }, amp: 24, grain: 420, open: [3.2e-3, 1.8e-3], close: [2.8e-4, 1.4e-4], layers: [[-14, 0xe2d0bc, 0], [-9000, 0xc8856c, 0]] }); } },
  { id: 'thyroid.wall', parent: 'thyroid.block', unitM: 1e-6, show: [2.2e-4, 1.4e-4], hide: [2.2e-7, 1.3e-7], box: { c: [SP[0], SP[1], -2], h: [35, 19, 7], soft: 2 }, async build(k) { await k.mesh('thyroid', 'wall', P, { tintV: tint } as any); } },
  // Just off the cells, in the store. Drawn at roughly half the real crowding so that single molecules can be told apart.
  { id: 'thyroid.store', parent: 'thyroid.wall', at: [SP[0], SP[1] + 11, 0.2], unitM: 1e-9, show: [6e-7, 3.4e-7], box: { c: [0, 0, 0], h: [300, 300, 300], soft: 50 }, near: 2.2, async build(k) {
    const R = rand(171), near: any[] = [], far: any[] = [], q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(); const beads = [-8.5, 0, 8.5];
    // each dimer stands in as three beads 9 nm apart that may not overlap
    const G = 10, key = (x: number, y: number, z: number) => ((Math.floor(x / G) + 64) * 128 + Math.floor(y / G) + 64) * 128 + Math.floor(z / G) + 64, grid = new Map<number, THREE.Vector3[]>(), b = beads.map(() => new THREE.Vector3()), p = new THREE.Vector3(), off: number[] = []; for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (let l = -1; l < 2; l++) off.push((i * 128 + j) * 128 + l);
    const clear = () => { for (const w of b) { if (w.z > 9 + 5 * Math.sin(w.x * 0.05) + 3 * Math.sin(w.y * 0.09)) return false; const c = key(w.x, w.y, w.z); for (const o of off) for (const h of grid.get(c + o) ?? []) if (h.distanceToSquared(w) < 84) return false; } return true; };
    for (let t = 0; t < 15000; t++) { q.setFromEuler(e.set(R() * 6.28, R() * 6.28, R() * 6.28)); p.set((R() - 0.5) * 230, (R() - 0.5) * 145, 12 - R() * 62); beads.forEach((y, i) => b[i].copy(v.set(0, y, 0).applyQuaternion(q).add(p))); if (!clear()) continue; for (const w of b) { const c = key(w.x, w.y, w.z), g = grid.get(c), k2 = w.clone(); g ? g.push(k2) : grid.set(c, [k2]); } (p.z > -16 ? near : far).push({ p: p.clone(), q: q.clone() }); }
    const set = (L: any[]) => (i: number, d: THREE.Object3D) => { d.position.copy(L[i].p); d.quaternion.copy(L[i].q); };
    await k.bakedSwarm('mol', 'thyroglobulin', near.length, set(near), TG, { position: jitter(0.5, 0.6) }); await k.bakedSwarm('mol', 'thyroglobulin_lo', far.length, set(far), TG, { position: jitter(0.5, 0.6) });
    k.swarm(new THREE.IcosahedronGeometry(0.42, 1), 260, (_, d) => d.position.set((R() - 0.5) * 220, (R() - 0.5) * 130, 14 - R() * 40), { part: { c: 0x7a4a9a, r: 0.3, t: 0.5, d: 0.05 }, position: jitter(1.2, 1.5) });
  } },
];
export const thyroid: Site = { id: 'thyroid_follicle', title: 'Thyroid', blurb: 'From the follicles of the gland to the protein that stores its hormone.', from: ['thyroid_gland'], handover: [0.009, 0.005], levels, hero: 1, stops: [
  { level: 'thyroid.block', at: [0, -375, 0], dir: [0.22, 0.3, 1], fov: 8.4e-4, title: 'Thyroid follicles', caption: 'Each round chamber holds a reserve of hormone. No other hormone gland keeps its product outside its cells like this.', labels: [{ text: 'Stored hormone', at: [-150, -430, -2], note: 'colloid' }, { text: 'Capsule', at: [300, -6, 0] }] },
  { level: 'thyroid.wall', em: 'tem', at: [SP[0], SP[1], 0], dir: [0.1, 0.16, 1], fov: 4.0e-5, title: 'Wall of a follicle', caption: 'The same cells fill the store and draw on it. They swallow droplets, cut the hormone free and pass it to the blood.', labels: [{ text: 'Stored hormone', at: [SP[0] - 12, SP[1] + 15.5, -1.5], note: 'colloid' }, { text: 'Follicle cell', at: [SP[0] + 4, SP[1] - 0.5, 0] }] },
  { level: 'thyroid.store', at: [0, 0, 0], dir: [0.12, 0.2, 1], fov: 1.05e-7, title: 'Thyroglobulin', caption: 'One of the largest proteins of the body. Iodine is fixed to it, and two of its building blocks join to make the hormone.', labels: [{ text: 'Thyroglobulin', at: [0, 0, 8], note: 'structure 6SCJ; packed even tighter in life' }, { text: 'Iodide', at: [-40, 26, 12] }], range: 6 },
] };
