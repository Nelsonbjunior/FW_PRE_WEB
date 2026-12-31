import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';

export const brandKinds = ['logo', 'icon'] as const;
export type BrandKind = typeof brandKinds[number];
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
export const MAX_BRAND_BYTES = 2 * 1024 * 1024;

/** Identifica PNG, JPEG e WebP pelos bytes iniciais (SVG fica de fora de propósito: pode carregar script). */
export function sniffImage(data: Uint8Array): string | null {
  const b = Buffer.from(data.subarray(0, 16));
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
export function pngSize(data: Uint8Array): { width: number; height: number } | null {
  const b = Buffer.from(data.subarray(0, 24));
  return b.length >= 24 && b.toString('ascii', 12, 16) === 'IHDR' ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : null;
}

const customFile = (root: string, kind: BrandKind) => ['png', 'jpg', 'webp'].map(ext => join(root, 'data', 'brand', `${kind}.${ext}`)).find(file => existsSync(file));
export const hasCustomBrand = (root: string, kind: BrandKind): boolean => !!customFile(root, kind);

export async function readBrand(root: string, kind: BrandKind): Promise<{ data: Buffer; type: string; etag: string; custom: boolean } | null> {
  const custom = customFile(root, kind);
  const file = custom ?? join(root, 'assets', 'brand', `${kind}.png`);
  try {
    const [data, info] = await Promise.all([readFile(file), stat(file)]);
    const ext = file.split('.').pop() ?? 'png';
    return { data, type: MIME[ext] ?? 'image/png', etag: `"${createHash('sha1').update(data).digest('hex').slice(0, 20)}-${info.size}"`, custom: !!custom };
  } catch { return null; }
}
export async function saveBrand(root: string, kind: BrandKind, data: Uint8Array): Promise<void> {
  const type = sniffImage(data);
  if (!type) throw new Error('Envie uma imagem PNG, JPEG ou WebP.');
  if (data.length > MAX_BRAND_BYTES) throw new Error('A imagem excede 2 MB.');
  await resetBrand(root, kind);
  await mkdir(join(root, 'data', 'brand'), { recursive: true });
  await writeFile(join(root, 'data', 'brand', `${kind}.${EXT[type]}`), data);
}
export async function resetBrand(root: string, kind: BrandKind): Promise<void> {
  for (const ext of ['png', 'jpg', 'webp']) await unlink(join(root, 'data', 'brand', `${kind}.${ext}`)).catch(() => {});
}

const same = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const inside = (child: string, parent: string) => same(child, parent) || (process.platform === 'win32' ? child.toLowerCase().startsWith(parent.toLowerCase() + sep) : child.startsWith(parent + sep));

/** Valida a pasta de firmwares escolhida na administração e devolve o caminho resolvido. */
export async function validateFolder(root: string, input: string, create: boolean): Promise<string> {
  const cleaned = input.trim().replace(/^["']+|["']+$/g, '');
  if (!cleaned) throw new Error('Informe o caminho da pasta.');
  if (!isAbsolute(cleaned)) throw new Error('Use um caminho completo, por exemplo D:\\PREMIUM\\Ploader\\Firmwares.');
  const dir = resolve(cleaned);
  if (same(parse(dir).root, dir)) throw new Error('Escolha uma pasta, não a raiz do disco.');
  const app = resolve(root);
  if (inside(app, dir)) throw new Error('Esta pasta contém a própria plataforma. Escolha uma pasta só de firmwares.');
  const reserved = ['.secrets', 'data', 'repository', 'staging', 'dist', 'node_modules', 'server', 'src', 'shared', 'assets', 'artifacts', 'backups', '.lixeira', 'scripts', 'tests', 'jlink-companion'];
  if (inside(dir, app) && (same(dir, app) || reserved.some(name => inside(dir, join(app, name))))) throw new Error('Esta pasta pertence ao sistema da plataforma. Escolha outra.');
  let info = await stat(dir).catch(() => null);
  if (!info) {
    if (!create) throw Object.assign(new Error('A pasta não existe. Marque "Criar a pasta se não existir" para criá-la.'), { code: 'MISSING' });
    await mkdir(dir, { recursive: true });
    info = await stat(dir);
  }
  if (!info.isDirectory()) throw new Error('O caminho informado é um arquivo, não uma pasta.');
  const probe = join(dir, `.premium-write-${process.pid}.tmp`);
  try { await writeFile(probe, 'ok'); await rm(probe, { force: true }); } catch { throw new Error('Sem permissão de escrita nesta pasta. A plataforma precisa gravar os pacotes publicados.'); }
  return dir;
}
