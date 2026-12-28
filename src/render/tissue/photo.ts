import { fetchAsset, assetURL } from '@/core/assets';
/** Real-photo mode: the cryosection of that level (Visible Human Project, U.S. National Library of Medicine), already fitted to this body, laid on the section plane. */
import * as THREE from 'three/webgpu';
import { positionWorld, texture, uniform, vec2, vec3, dot, float } from '../tsl';
import type { Ctx } from '../../core/contracts';
import { BodyMaterial, pixelNoise } from '../shared';

type Plane = 'axial' | 'coronal' | 'sagittal';
interface Set1 { step: number; count: number; first?: number; x?: [number, number]; y?: [number, number]; z?: [number, number] }
const DIR: Record<Plane, string> = { axial: 'ax', coronal: 'co', sagittal: 'sa' };
const u = (v: any) => uniform(v) as any;

export class PhotoPlane {
  mesh: THREE.Mesh; credit = 'Visible Human Project, U.S. National Library of Medicine'; shown = '';
  private meta?: Record<Plane, Set1>; private cache = new Map<string, THREE.Texture | Promise<void>>(); private loader = new THREE.ImageBitmapLoader();
  // filters are built into the shader: the placeholder has the same as the photographs
  private blank = Object.assign(new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1), { magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter }); private tex: any; private gain = u(1);
  private U = { ua: u(new THREE.Vector3(1, 0, 0)), va: u(new THREE.Vector3(0, 0, 1)), o: u(new THREE.Vector2()), s: u(new THREE.Vector2(1, 1)) };
  constructor(private ctx: Ctx) {
    this.loader.setOptions({ imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }); this.blank.needsUpdate = true; this.tex = texture(this.blank as any);
    const m = new BodyMaterial({ side: THREE.DoubleSide, color: 0x000000, roughness: 1 }, { structures: false, clip: false, ao: false }), P = positionWorld, U = this.U;
    const c = this.tex.sample(vec2(dot(P, U.ua), dot(P, U.va)).sub(U.o).div(U.s)); (m as any).specularIntensityNode = float(0); (m as any).emissiveNode = vec3(c.rgb).mul(this.gain); /* He stands with his forearms a little bent, the donor lay with them straight: below the armpit, where there is air between trunk and arm (trunk to 156 mm, arm from 169 mm, measured in every picture), the arms are left to the model. Otherwise two of each are seen. The scraps of forearm beside the hips are gone from the pictures themselves (waist.py), so the trunk is drawn to its edge. */
    const arm = P.x.abs().greaterThan(0.163).and(P.y.greaterThan(0.985)).and(P.y.lessThan(pixelNoise(5).mul(0.034).add(1.199)));      /* the last three centimetres fade from one to the other */ m.setMask(c.a.greaterThan(0.5).and(arm.not())); m.name = 'tissue photo';
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m); this.mesh.name = 'tissue/photo'; this.mesh.visible = false; this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false; ctx.scene.add(this.mesh);
  }
  private get(key: string) {
    const c = this.cache.get(key); if (c) { if (c instanceof THREE.Texture) { this.cache.delete(key); this.cache.set(key, c); return c; } return null; }
    this.cache.set(key, this.loader.loadAsync(assetURL(`assets/sections/${key}.webp`)).then((b) => {
      const t = new THREE.Texture(b as any); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true; this.cache.set(key, t);
      if (this.cache.size > 40) for (const [k, v] of this.cache) { if (v instanceof THREE.Texture && v !== this.tex.value) { v.dispose(); (v.image as any)?.close?.(); this.cache.delete(k); break; } }
    }).catch((e) => { console.warn('[tissue] photograph missing', key, e); }));
    return null;
  }
  update(on: boolean, n: THREE.Vector3, d: number) {
    if (!on) { this.mesh.visible = false; return; }
    if (!this.meta) { this.meta = {} as any; void fetchAsset(import.meta.env.BASE_URL + 'assets/sections/sections.json').then((r) => r.json()).then((j) => { this.credit = j.credit; this.meta = j; }).catch(() => console.warn('[tissue] no photographs')); return; }
    const a = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)], ax = a.indexOf(Math.max(...a)), plane = (['sagittal', 'axial', 'coronal'] as const)[ax], M = this.meta[plane]; if (!M) return;
    const off = d / (n.getComponent(ax) || 1), i = Math.max(0, Math.min(M.count - 1, Math.round((off - (M.first ?? 0)) / M.step))), key = (k: number) => `${DIR[plane]}/${String(k).padStart(3, '0')}`;
    const t = this.get(key(i)); for (const k of [1, -1, 2, -2, 3, -3]) if (i + k >= 0 && i + k < M.count) this.get(key(i + k));
    if (t) { this.tex.value = t; this.shown = key(i); } else if (!this.shown.startsWith(DIR[plane])) { this.mesh.visible = false; return; }
    const U = this.U, h = M.x ?? M.z!, v = plane === 'axial' ? M.z! : M.y!;
    U.ua.value.set(plane === 'sagittal' ? 0 : 1, 0, plane === 'sagittal' ? 1 : 0); U.va.value.set(0, plane === 'axial' ? 0 : 1, plane === 'axial' ? 1 : 0);
    if (plane === 'axial') { U.o.value.set(h[0], v[0]); U.s.value.set(h[1] - h[0], v[1] - v[0]); } else { U.o.value.set(h[0], v[1]); U.s.value.set(h[1] - h[0], v[0] - v[1]); }      // the upright pictures start at the top of the head
    const N = new THREE.Vector3().setComponent(ax, Math.sign(n.getComponent(ax)) || 1), A = U.ua.value as THREE.Vector3, B = U.va.value as THREE.Vector3, at = new THREE.Vector3().setComponent(ax, off).addScaledVector(N, 0.0006).addScaledVector(A, (h[0] + h[1]) / 2).addScaledVector(B, (v[0] + v[1]) / 2);
    this.mesh.matrix.makeBasis(A.clone().multiplyScalar(h[1] - h[0]), B.clone().multiplyScalar(v[1] - v[0]), N).setPosition(at); this.mesh.matrixWorldNeedsUpdate = true; this.mesh.visible = true;
    this.gain.value = 1.0 / Math.max(0.01, (this.ctx.services.render as any)?.exposure?.value ?? 1);
  }
}
