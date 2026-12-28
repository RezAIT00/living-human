/** Eyes: one watertight ball per side with a true corneal bulge (the pink tissue of the inner corner belongs to the tear film mesh, see expr.py). The iris is found by refracting the view ray through the cornea, so it sits 3 mm deep and slides behind the edge. */
import * as THREE from 'three/webgpu';
import { abs, atan, attribute, cameraPosition, dot, exp, float, length, max, min, mix, transformNormalToView, modelWorldMatrixInverse, mx_noise_float, normalGeometry, normalView, normalize, positionGeometry, property, refract, select, smoothstep, uniform, uniformArray, varying, vec2, vec3, vec4, int, normalLocal, positionLocal, mat3, positionView, positionViewDirection, diffuseContribution, roughness, specularColor, specularF90, uv, cameraProjectionMatrix, screenSize, sqrt } from '../tsl';
import { LTC_Evaluate, LTC_Uv } from '../tsl';
import { BodyMaterial, G } from '../shared';
import { SkinLighting } from './lighting';
import type { Face } from './face';

const RS = 12.1, RC = 7.8, RL = 5.9, ZL = Math.sqrt(RS * RS - RL * RL), ZC = ZL - Math.sqrt(RC * RC - RL * RL), ZI = ZL - 0.75;         // mm: sclera, cornea, limbus radius; iris plane
const diffN = property('vec3', 'lhEyeDiffuseN'), lidShade = property('float', 'lhLidShade');
class EyeLighting extends SkinLighting {
  constructor() { super(false); }
  directRectArea({ lightColor, lightPosition, halfWidth, halfHeight, reflectedLight, ltc_1, ltc_2 }: any) {
    const p0 = lightPosition.add(halfWidth).sub(halfHeight), p1 = lightPosition.sub(halfWidth).sub(halfHeight), p2 = lightPosition.sub(halfWidth).add(halfHeight), p3 = lightPosition.add(halfWidth).add(halfHeight), V = positionViewDirection, P = positionView.toVar(), lit = vec3(lightColor).mul(lidShade).toVar();
    const q = LTC_Uv({ N: normalView, V, roughness } as any), t1 = ltc_1.sample(q).level(0).toVar(), t2 = ltc_2.sample(q).level(0).toVar(), m = mat3(vec3(t1.x, 0, t1.y), vec3(0, 1, 0), vec3(t1.z, 0, t1.w)).toVar();
    reflectedLight.directSpecular.addAssign(lit.mul(specularColor.mul(t2.x).add(float(specularF90).sub(specularColor).mul(t2.y))).mul(LTC_Evaluate({ N: normalView, V, P, mInv: m, p0, p1, p2, p3 } as any)));
    reflectedLight.directDiffuse.addAssign(lit.mul(diffuseContribution).mul(LTC_Evaluate({ N: diffN, V, P, mInv: mat3(1, 0, 0, 0, 1, 0, 0, 0, 1), p0, p1, p2, p3 } as any)));
  }
}
class EyeMaterial extends BodyMaterial {
  aux: any; setupLightingModel() { return new EyeLighting() as any; }
  setupDiffuseColor(b: any) { super.setupDiffuseColor(b); diffN.assign(this.aux.n); lidShade.assign(this.aux.shade); }
  static get type() { return 'EyeMaterial'; }
}
function geometry() {
  const seg = 96, prof: [number, number][] = [], zs = (r: number) => Math.sqrt(Math.max(RS * RS - r * r, 0)), zc = (r: number) => ZC + Math.sqrt(Math.max(RC * RC - r * r, 0)), k = 0.32;
  const z = (r: number) => { if (r > 7.6) return zs(r); const a = zs(r), b = zc(r), h = Math.max(k - Math.abs(a - b), 0) / k; return Math.max(a, b) + h * h * k * 0.25; };
  for (let i = 0; i <= 56; i++) { const r = (i / 56) * 8.2; prof.push([r, z(r)]); } const a0 = Math.asin(8.2 / RS); for (let i = 1; i <= 18; i++) { const a = a0 + (i / 18) * (2.2 - a0); prof.push([RS * Math.sin(a), RS * Math.cos(a)]); }
  const pos: number[] = [], nor: number[] = [], idx: number[] = [], n = prof.length;
  for (let i = 0; i < n; i++) { const a = prof[Math.max(0, i - 1)], b = prof[Math.min(n - 1, i + 1)]; let nr = a[1] - b[1], nz = b[0] - a[0]; if (i === 0) { nr = 0; nz = 1; } const l = Math.hypot(nr, nz); for (let j = 0; j <= seg; j++) { const t = (j / seg) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t); pos.push((prof[i][0] * c) / 1000, (prof[i][0] * s) / 1000, prof[i][1] / 1000); nor.push((nr / l) * c, (nr / l) * s, nz / l); } }
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < seg; j++) { const a = i * (seg + 1) + j, b = a + seg + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx); return g;
}
export class Eyes {
  meshes: THREE.Mesh[] = []; group = new THREE.Group(); private pr = uniform(1.9); private lid: any = uniformArray(Array.from({ length: 32 }, () => new THREE.Vector4()), 'vec4'); private rot: any[] = [];
  constructor(private face: Face, opacity: (m: BodyMaterial) => void) {
    const g = geometry();
    (['L', 'R'] as const).forEach((s, i) => {
      const cu = face.lids[s], arr = this.lid, R = uniform(new THREE.Matrix3()); this.rot.push(R);
      /* what differs between the eyes are numbers, so both share one program: seed of the pattern, side, inner corner and width of the opening in mm */
      const own = uniform(new THREE.Vector4(i * 7.3 + 3.1, s === 'L' ? 1 : -1, cu.xa * 1000, (cu.xb - cu.xa) * 1000)) as any, se = own.x, sgn = own.y, xa = own.z, wd = own.w;
      const m = new EyeMaterial({ color: 0xffffff, roughness: 0.05 }, { structures: false }), p = varying(positionGeometry, 'vEye').mul(1000).toVar(), n = varying(normalGeometry, 'vEyeN').normalize().toVar(), cam = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz.mul(1000);
      const r = length(p.xy).toVar(), d = refract(normalize(p.sub(cam)), n, float(1 / 1.336)).toVar(), depth = float(ZI).sub(r.mul(0.0)).sub(p.z), hit = p.xy.add(d.xy.mul(depth.div(min(d.z, -0.05)))).toVar(), rh = length(hit).toVar(), dir = hit.div(max(rh, 1e-3)).toVar();
      /* iris */
      const w = rh.sub(this.pr).div(float(RL).sub(this.pr)).toVar(), wc = w.clamp(0, 1);
      const warp = mx_noise_float(vec3(dir.mul(2.3), wc.mul(1.3).add(se))).mul(0.10).add(mx_noise_float(vec3(dir.mul(8), wc.mul(7.5).add(se))).mul(0.042)).toVar(), dd = vec2(dir.x.mul(warp.cos()).sub(dir.y.mul(warp.sin())), dir.x.mul(warp.sin()).add(dir.y.mul(warp.cos())));
      const f1 = mx_noise_float(vec3(dd.mul(11), wc.mul(1.6).add(se))), f2 = mx_noise_float(vec3(dd.mul(27), wc.mul(2.6).add(se.mul(2)))), f3 = mx_noise_float(vec3(dd.mul(58), wc.mul(4).add(se))), fib = f1.mul(0.5).add(f2.mul(0.35)).add(f3.mul(0.25)).add(0.5).clamp(0, 1).toVar();
      const col = float(0.30).add(mx_noise_float(vec3(dir.mul(4.2), se)).mul(0.09)), inner = smoothstep(col.add(0.05), col.sub(0.06), wc).toVar(), ringC = exp(wc.sub(col).mul(13).pow(2).negate()), crypt = smoothstep(0.18, 0.42, mx_noise_float(vec3(dd.mul(5.2), wc.mul(3.4).add(se.mul(3))))).mul(smoothstep(0.95, 0.6, wc)).mul(smoothstep(0.1, 0.35, wc)), furrow = smoothstep(0.8, 1.0, wc.mul(23).add(mx_noise_float(vec3(dir.mul(3), 1)).mul(2)).sin()).mul(smoothstep(0.45, 0.8, wc)).mul(0.22);
      const outerC = mix(vec3(0.032, 0.040, 0.035), vec3(0.172, 0.186, 0.140), fib.pow(1.5)), innerC = mix(vec3(0.060, 0.028, 0.010), vec3(0.330, 0.190, 0.080), fib.pow(1.3));
      let iris: any = mix(outerC, innerC, inner.mul(0.62)).add(vec3(0.11, 0.095, 0.065).mul(ringC).mul(fib).mul(0.7)).mul(crypt.mul(0.55).oneMinus()).mul(furrow.oneMinus());
      const speck = smoothstep(0.52, 0.62, mx_noise_float(vec3(hit.mul(0.9), se.add(9)))); iris = mix(iris, vec3(0.12, 0.055, 0.018), speck.mul(0.7));
      iris = iris.mul(mix(float(1), float(0.13), smoothstep(0.70, 1.0, rh.div(RL)).pow(1.35))).mul(smoothstep(-0.005, 0.05, w).mul(0.75).add(smoothstep(0.03, 0.12, w).mul(0.25))).mul(0.90); iris = mix(vec3(iris.dot(vec3(0.30, 0.59, 0.11))).mul(vec3(1.03, 1, 0.93)), iris, 0.60);
      const pupil = smoothstep(0.02, -0.02, w.add(fib.sub(0.5).mul(0.012))); iris = mix(iris, vec3(0.0015, 0.0012, 0.001), pupil);
      /* sclera: ivory, thinner and bluish near the limbus, pink and vessel-rich towards the corners */
      const qh = (R as any).mul(p).toVar(), side = abs(qh.x).div(12), sdir = p.xy.div(max(r, 1e-3)), wv = mx_noise_float(p.mul(0.45).add(se)).mul(0.5);
      const line = (k: number, fr: number, th: number) => { const v = abs(mx_noise_float(vec3(sdir.mul(k).add(wv), r.mul(fr).add(se.mul(k))))); return smoothstep(th, th * 0.15, v); };
      const ves = line(3.2, 0.20, 0.045).mul(0.85).add(line(7.5, 0.36, 0.06).mul(0.55)).add(line(15, 0.7, 0.07).mul(0.32)).mul(smoothstep(6.2, 10.5, r)).mul(side.mul(1.1).add(0.45)).mul(mx_noise_float(p.mul(0.33).add(4)).mul(0.6).add(0.6).clamp(0, 1)).toVar();
      let scl: any = mix(vec3(0.52, 0.465, 0.41), vec3(0.50, 0.31, 0.26), smoothstep(0.30, 0.95, side).mul(0.8)); scl = mix(scl, vec3(0.37, 0.37, 0.36), smoothstep(8.0, 6.1, r).mul(0.6)); scl = mix(scl, vec3(0.46, 0.085, 0.06), ves.mul(0.72)); scl = mix(scl, vec3(0.50, 0.33, 0.27), smoothstep(-0.1, 0.7, mx_noise_float(p.mul(0.28).add(7))).mul(0.30)); scl = scl.mul(vec3(0.70, 0.66, 0.615)).mul(smoothstep(0.25, 0.95, side).mul(0.26).oneMinus()); scl = scl.mul(mx_noise_float(p.mul(0.8)).mul(0.04).add(1));
      const uu = qh.x.mul(sgn).sub(xa).toVar(), pk = mx_noise_float(p.mul(0.9).add(3)).mul(1.1); scl = mix(scl, vec3(0.47, 0.215, 0.18), smoothstep(9.4, 4.6, uu.add(pk)).mul(0.92)); scl = mix(scl, vec3(0.47, 0.24, 0.20), smoothstep(wd.sub(3.2), wd.sub(0.4), uu.add(pk.mul(0.5))).mul(0.75));      // the white runs out into the pink of both corners
      const im = smoothstep(6.30, 5.45, r.add(mx_noise_float(vec3(sdir.mul(6), se)).mul(0.12))).toVar();
      m.colorNode = vec4(mix(scl, iris, im), 1);
      /* lids: soft contact shadow, computed from the lid margins as they move */
      const u = qh.x.mul(sgn).sub(xa).div(wd).clamp(0, 1).mul(15).toVar(), i0 = int(u), at = int(sgn.mul(-8).add(8.5)), a0: any = arr.element(i0.add(at)), a1: any = arr.element(min(i0.add(1), int(15)).add(at)), lv = mix(a0, a1, u.fract()).toVar(), phi = atan(qh.y, qh.z);
      const up = lv.x.sub(phi), lo = phi.sub(lv.y), occ = smoothstep(-0.02, 0.56, up).pow(0.85).mul(smoothstep(-0.02, 0.11, lo)).mul(smoothstep(-0.3, 3.4, u).mul(smoothstep(15.3, 11.6, u)).mul(0.62).add(0.38)).mul(smoothstep(0.0, 0.7, u)).mul(smoothstep(15.0, 14.3, u)).toVar();
      (m as any).aoNode = occ.mul(0.82).add(0.18); const lashes = mx_noise_float(vec3(u.mul(2.6), up.mul(5), se)).mul(0.5).add(0.5).mul(smoothstep(0.42, 0.10, up)).mul(0.42).oneMinus(), shade = smoothstep(-0.01, 0.34, up).mul(0.56).add(smoothstep(0.08, 0.72, up).mul(0.39)).add(0.05).mul(lashes).mul(smoothstep(-0.5, 3.0, u).mul(smoothstep(15.5, 12.0, u)).mul(0.58).add(0.42)).mul(smoothstep(-0.02, 0.09, lo).mul(0.55).add(0.45));
      const bowl = normalize(vec3(hit.mul(-0.105).add(dir.mul(fib.sub(0.5)).mul(0.25)), 1)), nl = normalize(mix(n, bowl, im));
      m.aux = { n: (transformNormalToView as any)(nl).normalize(), shade };
      /* the catchlight is 1.5 mm wide: where a pixel is wider than that, the reflection is spread over the pixel (the cornea turns by 0.13 rad per mm), or the temporal filter throws the bright speck away and the eyes look dead from afar */
      const foot = positionView.z.negate().mul(2000).div((cameraProjectionMatrix as any).element(1).y.mul(screenSize.y)), spread = foot.sub(0.4).max(0).mul(0.07);
      m.roughnessNode = sqrt(sqrt(mix(float(0.17).add(mx_noise_float(p.mul(1.7)).mul(0.05)), float(0.045), smoothstep(6.6, 5.7, r)).pow(4).add(spread.mul(spread)))).min(0.5); (m as any).specularIntensityNode = float(0.8).mul(occ.mul(0.6).add(0.4)); m.ior = 1.376; m.scatterMm = mix(float(0.9), float(0.0), im); m.setMask(null); opacity(m);
      const e = new THREE.Mesh(g, m); e.name = `eye_${s}`; e.matrixAutoUpdate = false; e.frustumCulled = false; e.receiveShadow = true; this.meshes.push(e); this.group.add(e);
    });
  }
  update(head: THREE.Matrix4) {
    this.pr.value = this.face.pupil; const L = this.face.lidNow, T = new THREE.Matrix4(), Q = new THREE.Matrix4(), e = (u: number) => Math.pow(Math.sin(Math.PI * u), 0.7) || 0;
    (['L', 'R'] as const).forEach((s, i) => {
      const cu = this.face.lids[s], g = this.face.gaze[i]; Q.makeRotationFromEuler(new THREE.Euler(-g.y, g.x, 0, 'YXZ')); (this.rot[i].value as THREE.Matrix3).setFromMatrix4(Q);
      const m = this.meshes[i]; m.matrix.copy(head).multiply(T.makeTranslation(cu.c[0], cu.c[1], cu.c[2])).multiply(Q); m.matrixWorld.copy(m.matrix); m.matrixWorldNeedsUpdate = false;
      const b = L.bl[i], sx = s === 'L' ? 1 : -1; for (let k = 0; k < 16; k++) { const u = k / 15, ee = e(u); let up = cu.up[k] + (1 - b) * (ee * (-0.235 * L.dn + 0.13 * L.up)) - 0.06 * ee * L.sq[i], lo = cu.lo[k] + (1 - b) * (ee * (-0.075 * L.dn + 0.05 * L.up)) + 0.11 * ee * L.sq[i]; const c = cu.lo[k] + 0.13 * (cu.up[k] - cu.lo[k]); up += (c - up) * b; lo += (c - lo) * b; this.lid.array[i * 16 + k].set(up, lo, 0, 0); }
    });
  }
}
