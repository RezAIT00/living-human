/** Sheets of connective tissue on a wound wall. The label volume holds the linea alba or an aponeurosis one voxel thick, and the vote that evens out the
 *  voxels takes it for noise. Whatever runs along a good part of the cut is a sheet, so it is laid back in as a band of its own thickness at its own, smoothed depth.
 *  Both arrays are columns (along the cut) of `H` cells (inwards). */
export function layBands(raw: Int32Array, out: Int32Array, W: number, H: number, dy: number, du: number, sheet: (id: number) => number, free: (id: number) => boolean) {
  const seen = new Map<number, Float32Array>(), had = new Map<number, number>();
  for (let i = 0; i < W; i++) { const n = new Map<number, [number, number]>(); for (let j = 0; j < H; j++) { const id = raw[i * H + j]; if (!id || !sheet(id)) continue; const e = n.get(id) ?? [0, 0]; e[0] += j + 0.5; e[1]++; n.set(id, e); }
    for (const [id, [s, c]] of n) { let a = seen.get(id); if (!a) seen.set(id, (a = new Float32Array(W).fill(-1))); a[i] = s / c; had.set(id, (had.get(id) ?? 0) + 1); } }
  let laid = 0;
  for (const [id, n] of [...had].sort((a, b) => a[1] - b[1])) {
    if (n * du < 0.02 || n < W * 0.15) continue;      // shorter than two centimetres: a scrap, not a sheet
    const at = seen.get(id)!, R = Math.max(2, Math.round(0.007 / du)), half = sheet(id) / 2 / dy;
    for (let i = 0; i < W; i++) {
      let s = 0, w = 0, all = 0; for (let k = -R; k <= R; k++) { const x = i + k; if (x < 0 || x >= W) continue; const g = Math.exp(-3 * (k / R) ** 2); all += g; if (at[x] >= 0) { s += at[x] * g; w += g; } }
      const there = w / all; if (there < 0.35) continue; const c = s / w, h = Math.max(0.75, half * Math.min(1, (there - 0.35) / 0.25 + 0.4));
      for (let j = Math.max(0, Math.round(c - h)); j < Math.min(H, Math.round(c + h)); j++) if (free(out[i * H + j])) { out[i * H + j] = id; laid++; }
    }
  }
  return laid;
}

/** Twice as fine in both directions. Every fine cell takes the id with the most weight among the cells round it (a bell of about one cell's width), which turns
 *  steps of one to two millimetres into even outlines. `ids` runs row by row, as the texture does. */
export function finer(ids: Int32Array, W: number, H: number, sigma = 0.95): Int32Array {
  const R = 2, N = 2 * R + 1, out = new Int32Array(W * H * 4), bell = (f: number) => Float32Array.from({ length: N }, (_, k) => Math.exp(-0.5 * ((k - R - f) / sigma) ** 2)), near = [bell(-0.25), bell(0.25)], vi = new Int32Array(N * N), vw = new Float32Array(N * N), px = new Int32Array(N * N);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const me = ids[j * W + i]; let same = true; for (let b = 0; b < N; b++) { const y = Math.max(0, Math.min(H - 1, j + b - R)) * W; for (let a = 0; a < N; a++) { const id = ids[y + Math.max(0, Math.min(W - 1, i + a - R))]; px[b * N + a] = id; if (id !== me) same = false; } }
    for (let q = 0; q < 4; q++) {
      const fx = near[q & 1], fy = near[q >> 1], to = (j * 2 + (q >> 1)) * W * 2 + i * 2 + (q & 1); if (same) { out[to] = me; continue; }
      let k = 0, top = 0; for (let b = 0; b < N; b++) for (let a = 0; a < N; a++) { const id = px[b * N + a]; let s = 0; while (s < k && vi[s] !== id) s++; if (s === k) { vi[k] = id; vw[k++] = 0; } vw[s] += fx[a] * fy[b]; if (vw[s] > vw[top]) top = s; }
      out[to] = vi[top];
    }
  }
  return out;
}
