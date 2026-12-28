import { unpack } from './unpack';
const me = globalThis as unknown as { onmessage: ((e: MessageEvent) => void) | null; postMessage(m: unknown, t?: Transferable[]): void };
me.onmessage = async (e) => { const { id, verts, indices, a, b } = e.data; try { const u = await unpack(verts, indices, a, b); me.postMessage({ id, u }, [u.pos.buffer, u.nor.buffer, u.surf.buffer, u.mid.buffer, u.index.buffer]); } catch (x) { me.postMessage({ id, error: String(x) }); } };
