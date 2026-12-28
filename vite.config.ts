import { defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const directory = join(root, 'public/assets');

// Static hosts serve these as ordinary files. Index them once so fetches and
// preload hints use the same URL, including the version of each asset.
const files: Record<string, [url: string, inflatedBytes: number]> = {};
for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  const name = path.slice(directory.length + 1).replaceAll('\\', '/');
  const key = 'assets/' + name.replace(/\.gz\.bin$/, '');
  if (files[key]) throw new Error('Duplicate asset ' + key);
  const bytes = readFileSync(path);
  const version = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
  // The last four bytes of each single-member gzip hold the decoded size.
  const size = name.endsWith('.gz.bin') ? bytes.readUInt32LE(bytes.length - 4) : 0;
  files[key] = ['./assets/' + name + '?v=' + version, size];
}

const firstFetch = [
  'anatomy/atlas.json', 'motion/rig.json', 'anatomy/facts.json', 'anatomy/centerlines.json',
  'skin/skin.json', 'skin/skin.bin', 'skin/skin_bones.bin', 'skin/skin0_a_s.webp',
  'skin/skin0_b_s.webp', 'skin/skin1_a_s.webp', 'skin/skin1_b_s.webp', 'skin/micro_face_s.webp',
  'skin/micro_body_s.webp', 'skin/skin_grad.bin', 'skin/skin_attr.bin', 'skin/expr.bin', 'skin/hair.bin',
];

export default defineConfig({
  base: './',
  resolve: { alias: { '@': join(root, 'src') } },
  worker: { format: 'es' },
  define: { __LH_ASSETS__: JSON.stringify(files) },
  server: { watch: { ignored: ['**/.local/**'] } },
  build: { target: 'es2022', chunkSizeWarningLimit: 8000 },
  plugins: [{
    name: 'living-human-static',
    transformIndexHtml() {
      return firstFetch.map(name => ({
        tag: 'link', injectTo: 'head' as const,
        attrs: { rel: 'preload', as: 'fetch', crossorigin: 'anonymous', href: files['assets/' + name][0] },
      }));
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'CREDITS.md', source: readFileSync(join(root, 'CREDITS.md')) });
    },
  }],
});

