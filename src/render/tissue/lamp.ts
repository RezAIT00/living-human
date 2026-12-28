/** Light inside an opened body. A point down in an opening sees only the piece of the room that the opening leaves free, so the studio must not mirror in it (nothing in a body looks like chrome);
 *  what it does see is the surgeon's lamp, a narrow beam along the axis of the opening. Both are plain arithmetic on a few uniforms: no light is added, no shader is rebuilt when an operation begins. */
import * as THREE from 'three/webgpu';
import { abs, cameraViewMatrix, cross, diffuseColor, dot, exp, float, max, min, mix, normalize, normalView, positionViewDirection, smoothstep, sqrt, uniform, vec3, vec4 } from '../tsl';
import { clearcoatNormalView, faceDirection, normalViewGeometry } from 'three/tsl';
import { screenAO } from '../shared';

const v3 = (x = 0, y = 0, z = 0) => uniform(new THREE.Vector3(x, y, z)) as any;
/** c, n, e: middle, outward normal and length axis of the opening in the resting body; a, b half width and half length (m); on 0..1; to: towards the lamp, in the world; power: irradiance */
export const OP = { c: v3(), n: v3(0, 0, 1), e: v3(0, 1, 0), a: uniform(0.03) as any, b: uniform(0.1) as any, on: uniform(0) as any, to: v3(0, 0, 1), power: uniform(1.9) as any, /** how fast the beam loses light on its way down, per metre */ fall: uniform(-3.5) as any, chest: uniform(0) as any };
const frame = (p: any) => { const r = p.sub(OP.c).toVar(), h = dot(r, OP.n).negate().toVar(), x = abs(dot(r, cross(OP.n, OP.e))).toVar(), y = abs(dot(r, OP.e)).toVar(); return { h, x, y, near: smoothstep(0.19, 0.15, x).mul(smoothstep(OP.b.add(0.13), OP.b.add(0.08), y)).mul(OP.on) }; };
/** share of the room that a point in the body sees through the opening, 1 where no operation is open */
export const sky = (p: any) => {
  const { h, x, y, near } = frame(p), d = h.max(0.004), dx = x.sub(OP.a).max(0).div(d), dy = y.sub(OP.b).max(0).div(d);
  const f = OP.a.mul(OP.b).div(sqrt(OP.a.mul(OP.a).add(h.mul(h)).mul(OP.b.mul(OP.b).add(h.mul(h))))).div(dx.mul(dx).add(1)).div(dy.mul(dy).add(1));
  return mix(float(1), f, near.mul(smoothstep(0.002, 0.012, h))).clamp(0.02, 1);
};
/** the lamp: diffuse light and small wet glints, only within the beam */
/** `firm` 0..1: how much of the fine relief the light sees. Fat scatters light so far that its lobules never show hard shadows. */
export const beam = (p: any, coat: any = 0.8, coatRough: any = 0.16, extra: any = 1, firm: any = 0.75) => {
  const { h, x, y } = frame(p), q = x.div(OP.a.mul(1.25)), r = y.div(OP.b.mul(1.38)), spot = smoothstep(1.35, 0.80, sqrt(q.mul(q).add(r.mul(r)))).mul(smoothstep(-0.006, 0.004, h)).mul(exp(h.max(0).mul(OP.fall)));
  const L = normalize((cameraViewMatrix as any).mul(vec4(OP.to, 0)).xyz).toVar(), nl = dot(normalize(mix((normalViewGeometry as any).mul(faceDirection), normalView, firm)), L), wrap = nl.add(0.30).div(1.30).max(0), ao = screenAO().toVar();
  const N = clearcoatNormalView as any, H = normalize(L.add(positionViewDirection)), nh = dot(N, H).max(0), al = max(float(coatRough), 0.13).pow(2), a2 = al.mul(al), t = nh.mul(nh).mul(a2.sub(1)).add(1), D = a2.div(t.mul(t).mul(3.1416)), hv = dot(positionViewDirection, H).max(0.05), F = hv.oneMinus().pow(5).mul(0.96).add(0.04);
  const spec = min(D.mul(F).mul(0.25).div(hv.mul(hv).max(0.1)), float(2.0)).mul(dot(N, L).max(0)).mul(float(coat));
  return (diffuseColor as any).rgb.mul(wrap.div(3.1416)).mul(ao.mul(0.75).add(0.25)).add(spec.mul(ao)).mul(vec3(1, 0.955, 0.895)).mul(spot.mul(OP.on).mul(OP.power).mul(extra));
};
/** Gives a material of mine both. `slit` darkens it further (a narrow cut inside an organ). */
export function operated(m: any, p: any, o: { coat?: any; coatRough?: any; slit?: any; lamp?: any; firm?: any } = {}) {
  const base = m.setupAmbientOcclusion, see = o.slit ? sky(p).mul(o.slit) : sky(p);
  m.setupAmbientOcclusion = function (b: any) { const own = this.aoNode; this.aoNode = own ? own.mul(see) : see; base.call(this, b); this.aoNode = own; };
  m.emissiveNode = beam(p, o.coat, o.coatRough, o.lamp ?? 1, o.firm ?? 0.75); return m;
}
