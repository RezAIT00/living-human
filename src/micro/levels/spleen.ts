// Spleen: white pulp round its artery, red pulp full of blood, and the wall that old red cells cannot pass.
import * as THREE from 'three/webgpu';
import { mix, vec3, smoothstep } from 'three/tsl';
import type { Site } from '../sites';
import type { Kit, LevelDef, V3 } from '../engine/stage';
import type { N, Part } from '../engine/look';
import { surround } from '../engine/props';
import { flow } from '../engine/flow';
import { rand } from './molecules';
/** Ids match src/micro/bake/scenes/spleen.ts. */
const P: Record<number, Part> = { 0: { c: 0x9c2a1e, r: 0.4, t: 0.62, d: 0.35, g: 0.4, v: 0.35 }, 1: { c: 0xd8b0aa, r: 0.38, t: 0.75, d: 0.4, v: 0.25 }, 2: { c: 0x6a4a8a, r: 0.42, t: 0.5, d: 0.45, v: 0.35 }, 3: { c: 0xd9a074, r: 0.36, t: 0.75, d: 0.42, v: 0.3 }, 4: { c: 0xb05a3c, r: 0.38, t: 0.6, d: 0.4, v: 0.3 }, 5: { c: 0x8a5a24, r: 0.4, t: 0.4, d: 0.3 }, 6: { c: 0xdc9f8c, r: 0.34, t: 0.75, d: 0.4, v: 0.28 }, 7: { c: 0xeee2c6, r: 0.34, t: 0.7, d: 0.25 }, 8: { c: 0xd9b7a2, r: 0.4, t: 0.72, d: 0.5, v: 0.3 }, 9: { c: 0xe4cdb6, r: 0.4, t: 0.7, d: 0.5, v: 0.25 }, 10: { c: 0xc4685a, r: 0.36, t: 0.65, d: 0.5, v: 0.3 }, 11: { c: 0x7a1912, r: 0.4, t: 0.6, d: 0.5, g: 0.6 }, 12: { c: 0xd6b6c0, r: 0.38, t: 0.75, d: 0.4, v: 0.25 }, 13: { c: 0xb99ac0, r: 0.38, t: 0.7, d: 0.4, v: 0.25 }, 14: { c: 0x7a2e24, r: 0.5, t: 0.4, d: 0.5 }, 15: { c: 0xf0dcc4, r: 0.34, t: 0.75, d: 0.25 }, 16: { c: 0xa85a3c, r: 0.36, t: 0.6, d: 0.25 }, 17: { c: 0x3f2b66, r: 0.4, t: 0.5, d: 0.3 }, 18: { c: 0xe0a894, r: 0.34, t: 0.75, d: 0.3 }, 19: { c: 0xd9cfe0, r: 0.34, t: 0.7, d: 0.25 } };
const tint = (m: N, is: any): N => mix(vec3(1), mix(vec3(1.45, 1.3, 1.2), vec3(0.72, 0.62, 0.8), smoothstep(0.2, 0.95, m.y)), is(2)).mul(mix(vec3(1), mix(vec3(0.86, 0.84, 0.86), vec3(1.1, 1.06, 1.03), m.y), is(0, 1, 3, 6, 8, 9, 12, 13))).mul(mix(vec3(1), vec3(0.72, 0.4, 0.36), is(8).mul(smoothstep(0.35, 0.45, m.z)).mul(smoothstep(0.55, 0.65, m.z).oneMinus()))) /* red pulp is steeped in blood */;
const SP: V3 = [-196, -590, 0], R = 17;
const levels: LevelDef[] = [
  { id: 'spleen.block', unitM: 1e-6, hide: [5e-6, 3e-6], async build(k: Kit) { await k.mesh('spleen', 'block', P, { tintV: tint } as any); surround(k, { sides: 90, size: 12000, hole: { x: 533, back: 11, bottom: 795 }, color: 0x9a4a44, part: { r: 0.2, t: 0.75, d: 0.5, g: 1.2 }, amp: 20, grain: 420, open: [3.0e-3, 1.7e-3], close: [2.6e-4, 1.3e-4], layers: [[-34, 0xdcc4ae, 0], [-9000, 0x93382e, 16]] }); } },
  { id: 'spleen.sinus', parent: 'spleen.block', unitM: 1e-6, show: [1.5e-4, 9.1e-5], box: { c: [SP[0], SP[1] - 8.5, -8], h: [46, 33.5, 16], soft: 2.5 }, async build(k) { await k.mesh('spleen', 'sinus', P, { tintV: tint } as any);
    const G = rand(211), p: V3[][] = []; for (let i = 0; i < 11; i++) { const a = -Math.PI * G(), q = R * (0.18 + 0.42 * G()), y = Math.cos(a) * q, z = Math.sin(a) * q - 3.2, w = (G() - 0.5) * 5; p.push([[SP[0] - 60, SP[1] + y, z], [SP[0] - 20, SP[1] + y + w, z - 0.6], [SP[0] + 20, SP[1] + y - w, z], [SP[0] + 60, SP[1] + y, z]]); } flow(k, p, { spacing: 30, speed: 9, r: 1, wander: 0.8, sat: () => 0.72 }); } },
];
export const spleen: Site = { id: 'spleen', title: 'Spleen', blurb: 'From the filter for blood to the slits that test every red cell.', from: ['spleen'], handover: [0.009, 0.005], levels, hero: 1, stops: [
  { level: 'spleen.block', at: [0, -290, 0], dir: [0.08, 0.17, 1], fov: 5.95e-4, title: 'Spleen', caption: 'Pale islands of white cells guard the arteries. The red pulp between them filters all the blood of the body many times a day.', labels: [{ text: 'White pulp', at: [150, -430, 0], note: 'B cells multiply here' }, { text: 'Artery', at: [-120, -262, -2], note: 'in a sleeve of T cells' }, { text: 'Red pulp', at: [360, -330, 0] }, { text: 'Capsule', at: [120, -18, 0] }, { text: 'Strut', at: [-430, -210, 0], note: 'trabecula' }] },
  { level: 'spleen.sinus', em: 'tem', at: [SP[0], SP[1] - 8, 0], dir: [0.1, 0.2, 1], fov: 5.6e-5, title: 'The test for red cells', caption: 'The wall of a sinus is like a barrel: long cells, held by hoops. Supple red cells slip between the staves. Stiff old ones stay behind and are eaten.', labels: [{ text: 'Red cell squeezing in', at: [SP[0] - 15, SP[1] - 17, 0] }, { text: 'Lining cell', at: [SP[0] + 26, SP[1] - 9, -14], note: 'one stave' }, { text: 'Hoop', at: [SP[0] + 4, SP[1] - 19.6, 0], note: 'ring fibre' }, { text: 'Scavenger cell', at: [SP[0] + 24, SP[1] - 36, 0], note: 'digesting red cells' }, { text: 'Inside the sinus', at: [SP[0] - 24, SP[1] + 6, -6] }], range: 6 },
] };
void THREE;
