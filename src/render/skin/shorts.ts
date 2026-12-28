/** Plain dark fitted shorts: cotton jersey with a visible knit up close, soft grazing sheen, waistband and hems. */
import * as THREE from 'three/webgpu';
import { abs, atan, attribute, dFdx, dFdy, exp, float, fract, floor, length, max, mix, mx_noise_float, normalGeometry, normalLocal, positionGeometry, positionLocal, select, uniform, sin, smoothstep, varying, vec2, vec3, vec4, vertexIndex } from '../tsl';
import { BodyMaterial, screenAO } from '../shared';
import { loadPack } from './load';
import { bump } from './material';
import { clothRow, skin8, skinHook } from './bones';

/** 0..1: waistband rolled down in front, for operations on the belly */
export const waistFold = uniform(0);
/** 0..1 for each leg (x his left): how far the hip is bent away from standing; the cloth gathers with it */
export const legBend = uniform(new THREE.Vector2());
/** moves with the skin under it: every cloth point uses the eight bones of the skin point it grew from */
class Cloth extends BodyMaterial { row = 0; setupPosition(b: any) { (positionLocal as any).addAssign((attribute('fold', 'vec3') as any).mul(waistFold)); (normalLocal as any).addAssign((attribute('foldn', 'vec3') as any).mul(waistFold)); const h = skinHook(() => attribute('vid', 'float'), undefined, undefined, () => float(vertexIndex as any).add(this.row)); h.before(); const p = super.setupPosition(b); h.after(b); return p; } static get type() { return 'ClothMaterial'; } }
export async function makeShorts(base: string, sk: THREE.Skeleton) {
  const { geometry } = await loadPack(base + 'shorts'), m = new Cloth({ color: 0xffffff, roughness: 0.92, sheen: 1, sheenRoughness: 0.45 }, { structures: false }); m.row = clothRow(geometry.getAttribute('position').count);
  const p = varying(positionGeometry, 'vRestC').mul(1000).toVar(), n = abs(varying(normalGeometry, 'vRestCN')).toVar(), hem = varying(attribute('hem', 'vec2') as any, 'vHem'), px = max(length(dFdx(p)), length(dFdy(p)));
  const turn = smoothstep(0.40, 0.60, n.x.div(n.x.add(n.z).add(1e-3))).toVar(), wide = select(p.y.greaterThan(900), float(32), float(17)), rib = smoothstep(wide.add(0.4), wide.sub(0.4), hem.x.mul(1000)), leg = select(p.y.lessThan(850), float(1), float(0)), ua = atan(p.x.sub(p.x.sign().mul(leg).mul(95)), p.z).mul(mix(float(150), float(85), leg));       // the ribs of band and hems run round the waist and each leg
  /* knit: rows of small v shapes, 0.75 mm wide wales, 0.55 mm courses; ribbed band at the waist and hems */
  const b = p.y.div(0.55), knit = (u: any) => { const a = u.div(0.75); return sin(a.mul(6.2831853)).mul(0.030).add(sin(b.add(abs(fract(a).sub(0.5)).mul(1.3)).mul(6.2831853)).mul(0.022)); }, k = mix(knit(p.x), knit(p.z), turn).toVar(), r = sin(ua.div(1.6).mul(6.2831853)).mul(0.10), fade = smoothstep(0.35, 0.10, px), stitch = smoothstep(0.35, 0.0, abs(hem.x.mul(1000).sub(wide))).mul(0.12);
  /* wrinkles of thin jersey (mm): drag lines fanning from the crotch to the hip, short cross folds under the seat and above the hem; they deepen and spread as that hip bends */
  const sd = p.x.sign(), ax = abs(p.x).toVar(), bend = select(p.x.greaterThan(0), legBend.x, legBend.y).toVar(), along = ax.mul(0.78).add(p.y.mul(0.62)), across = ax.mul(-0.62).add(p.y.mul(0.78));
  const soft = px.mul(0.03).add(0.004).min(0.05).toVar();                                        // a rounded back: a knife edge would draw thin scratches on the cloth, the more so from afar
  const crease = (u: any, v: any, se: number) => { const w = mx_noise_float(vec3(u, v, sd.mul(3.1).add(se))).toVar(), q = float(1.12).sub(w.mul(w).add(soft).sqrt().mul(1.9)).max(0); return q.mul(q); };
  const lap = smoothstep(150, 20, abs(p.y.sub(872).add(ax.mul(0.18)))), groin = vec2(ax.sub(66).div(62), p.y.sub(842).div(52)).length().toVar(), fan = smoothstep(1.35, 0.0, groin).mul(bend.mul(1.9).add(0.42)).mul(mx_noise_float(vec3(ax.div(38), p.y.div(30), sd.mul(5))).mul(0.8).add(0.75).clamp(0.1, 1.4));
  const low = smoothstep(800, 725, p.y).mul(bend.mul(1.2).add(0.35)), seat = smoothstep(10, -40, p.z).mul(smoothstep(900, 820, p.y)).mul(0.28), front = smoothstep(-10, 45, p.z);
  const wr = crease(across.div(21), along.div(85), 0).mul(fan).mul(1.15).add(crease(p.y.div(19).add(ax.div(90)), ax.div(70), 5).mul(low.add(seat))).add(crease(p.y.div(25).sub(ax.div(80)), ax.div(75), 9).mul(lap).mul(front).mul(bend).mul(2.4)).add(mx_noise_float(vec3(across.div(24), along.div(80), sd)).mul(0.55)).mul(rib.oneMinus()).mul(smoothstep(0.0, 14.0, hem.x.mul(1000).sub(wide))).mul(smoothstep(0.0, 9.0, ax)).toVar();          // the pattern differs left and right: nothing at the midline, or its step shows as a dashed line
  /* side seams and the seam at the back: a rolled ridge with a row of stitches on both sides */
  const seamAt = (d: any) => exp(d.div(0.9).pow(2).negate()).mul(-0.32).add(exp(abs(d).sub(2.0).div(0.8).pow(2).negate()).mul(0.20)).add(smoothstep(0.30, 0.0, abs(abs(d).sub(3.1))).mul(smoothstep(-0.2, 0.5, sin(p.y.mul(6.2831853 / 2.6)))).mul(0.11).mul(smoothstep(0.6, 0.2, px)));
  const seam = seamAt(p.z.sub(-6).add(p.y.sub(850).mul(0.03))).mul(smoothstep(95, 112, ax)).add(seamAt(p.x).mul(smoothstep(-20, -50, p.z)).mul(smoothstep(815, 835, p.y))).mul(rib.oneMinus()).toVar();
  /* hem and band are sewn down with two rows of stitches */
  const row = (o: number) => smoothstep(0.34, 0.0, abs(hem.x.mul(1000).sub(wide.sub(o)))).mul(smoothstep(-0.3, 0.4, sin(ua.mul(6.2831853 / 2.4)))).mul(0.10).mul(smoothstep(0.6, 0.2, px)), sewn = row(1.6).add(row(5.2)).toVar();
  const h = mix(k.mul(fade), r.mul(smoothstep(0.45, 0.2, px)), rib).sub(stitch).add(mx_noise_float(p.mul(0.9)).mul(0.02)).add(wr).add(seam).add(sewn).add(smoothstep(0.0, 1.6, hem.x.mul(1000)).mul(rib).mul(0.25)).toVar();
  const calm = smoothstep(7, 2.5, px).mul(0.001); m.normalNode = bump(dFdx(h).mul(calm), dFdy(h).mul(calm));       // where the rolled band squeezes many rows of cloth into a pixel its relief means nothing
  const heather = mx_noise_float(p.mul(vec3(1.5, 0.55, 1.5))).mul(0.26).add(mx_noise_float(p.mul(vec3(0.42, 0.13, 0.42))).mul(0.13)).add(1), c = vec3(0.060, 0.064, 0.073);
  (m as any).aoNode = screenAO().mul(2.1);        // light that has entered the jersey comes out again between its loops, also on the side turned away from the lamps: without it dark cloth in shadow is a black hole
  m.colorNode = vec4(c.mul(heather).mul(mix(float(1), float(0.8), rib)).mul(k.mul(9).mul(fade).add(1)).mul(seam.min(0).mul(1.6).add(1)).mul(wr.sub(0.4).mul(0.16).add(1).clamp(0.7, 1.25)), 1); (m as any).sheenNode = vec3(0.10, 0.11, 0.13); (m as any).specularIntensityNode = float(0.4); m.side = THREE.DoubleSide;
  const sh = skin8(attribute('vid', 'float'), (positionGeometry as any).add((attribute('fold', 'vec3') as any).mul(waistFold)).toVar(), (normalGeometry as any).toVar()); (m as any).castShadowPositionNode = sh.position.sub(sh.normal.mul(0.0022));       // rolled down, its shadow rolls down with it
  const mesh = new THREE.SkinnedMesh(geometry, m); mesh.name = 'shorts'; mesh.bind(sk, new THREE.Matrix4()); mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false; return mesh;
}
