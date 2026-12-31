import { existsSync, mkdirSync, realpathSync, watch, type FSWatcher } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import semver from 'semver';
import type { FolderPackage, FolderState, Release, SyncSummary } from '../shared/types.ts';
import type { Store } from './store.ts';
import { addRelease, manifestSchema, metadataSchema, readArtifact, safeName, slugify } from './repository.ts';

const sidecarSchema = z.object({ productId: z.string().optional(), productName: z.string().optional(), hardware: z.string().optional(),
  channel: z.enum(['stable', 'beta']).optional(), notes: z.string().optional() });
export type PackageMeta = { productId: string; productName: string; hardware: string; channel: 'stable' | 'beta'; notes: string };
export type FolderChange = { imported: { productName: string; version: string; path: string }[]; problems: { path: string; message: string; status: string }[] };
type Cached = { signature: string; generation: number; entry: FolderPackage; key: string | null };

const SETTLE_MS = 2000;
const POLL_MS = 8000;
const problemText = (error: unknown): string => {
  if (error instanceof z.ZodError) return error.issues.map(issue => `${issue.path.join('.') || 'valor'}: ${issue.message}`).join('; ').slice(0, 400);
  return (error instanceof Error ? error.message : String(error)).slice(0, 400);
};

/**
 * Pasta FIRMWARE: fonte de entrada dos pacotes (formato Ploader: ploader.json + binários).
 * - "Publicar firmware" grava aqui; pacotes copiados à mão aparecem em segundos.
 * - A mesma versão (produto + revisão de hardware + versão) não pode existir duas vezes.
 */
export class FirmwareFolder {
  dir: string;
  private entries = new Map<string, Cached>();
  private watcher: FSWatcher | null = null;
  private poll: NodeJS.Timeout | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> = Promise.resolve();
  private generation = 0;
  private lastScan: string | null = null;
  private stopped = false;

  private root: string;
  private store: Store;
  private onChange: (change: FolderChange) => void;

  private exportExisting: boolean;

  constructor(root: string, store: Store, onChange: (change: FolderChange) => void = () => {}, options: { dir?: string; exportExisting?: boolean } = {}) {
    this.root = root; this.store = store; this.onChange = onChange;
    this.dir = resolve(options.dir ?? join(root, 'FIRMWARE'));
    this.exportExisting = options.exportExisting ?? false;
    mkdirSync(this.dir, { recursive: true });
  }

  async start(): Promise<void> {
    if (this.exportExisting) await this.exportMissing().catch(() => {});
    try {
      // Caminho real (nome longo): o libuv do Windows aborta o processo se o caminho observado usar nomes curtos 8.3.
      this.watcher = watch(realpathSync.native(this.dir), { recursive: true, persistent: false }, (_event, name) => {
        if (name && /(^|[\\/])\./.test(String(name))) return; // .lixeira e pastas temporárias
        this.schedule(700);
      });
      this.watcher.on('error', () => { this.watcher?.close(); this.watcher = null; });
    } catch { this.watcher = null; }
    this.poll = setInterval(() => this.schedule(0), POLL_MS);
    this.poll.unref();
    await this.scan();
  }

  stop(): void {
    this.stopped = true;
    this.watcher?.close(); this.watcher = null;
    if (this.poll) clearInterval(this.poll);
    if (this.timer) clearTimeout(this.timer);
  }

  /** Troca a pasta monitorada em execução: para o monitor, esvazia o cache e varre a nova pasta. */
  async setDir(dir: string): Promise<void> {
    this.stop();
    this.dir = resolve(dir);
    this.entries.clear(); this.lastScan = null; this.generation++;
    this.stopped = false;
    await this.start();
  }

  invalidate(): void { this.generation++; this.schedule(50); }

  private schedule(delay: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.scan().catch(() => {}); }, delay);
    this.timer.unref();
  }

  summary(): SyncSummary {
    const list = [...this.entries.values()].map(item => item.entry);
    return { watching: this.watcher !== null || this.poll !== null, lastScan: this.lastScan, packages: list.length,
      conflicts: list.filter(item => item.status === 'conflict').length, invalid: list.filter(item => item.status === 'invalid').length,
      waiting: list.filter(item => item.status === 'waiting').length };
  }

  state(): FolderState {
    const order = { conflict: 0, invalid: 1, waiting: 2, imported: 3, synced: 4 } as const;
    const entries = [...this.entries.values()].map(item => item.entry)
      .sort((a, b) => order[a.status] - order[b.status] || a.path.localeCompare(b.path, 'pt-BR'));
    return { ...this.summary(), dir: this.dir, entries };
  }

  scan(): Promise<void> {
    this.running = this.running.then(() => this.scanNow()).catch(() => {});
    return this.running;
  }

  private abs(rel: string): string {
    const location = resolve(this.dir, rel);
    if (location !== this.dir && !location.startsWith(this.dir + sep)) throw new Error('Caminho fora da pasta FIRMWARE.');
    return location;
  }
  private rel(location: string): string { return relative(this.dir, location).split(sep).join('/'); }
  relPath(productId: string, version: string, hardware: string): string {
    return `${productId.toUpperCase()}_${version}${hardware === 'padrao' ? '' : `_HW-${hardware}`}`;
  }
  exists(productId: string, version: string, hardware: string): boolean {
    const key = `${productId}|${hardware}|${version}`.toLowerCase();
    return existsSync(this.abs(this.relPath(productId, version, hardware))) || [...this.entries.values()].some(item => item.key === key);
  }

  private async findPackages(dir: string, depth = 0): Promise<string[]> {
    const list = await readdir(dir, { withFileTypes: true }).catch(() => []);
    if (depth > 0 && list.some(item => item.isFile() && item.name.toLowerCase() === 'ploader.json')) return [dir];
    if (depth >= 4) return [];
    const found: string[] = [];
    for (const item of list.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')))
      if (item.isDirectory() && !item.name.startsWith('.')) found.push(...await this.findPackages(join(dir, item.name), depth + 1));
    return found;
  }

  private async signature(dir: string): Promise<{ value: string; newest: number }> {
    const parts: string[] = []; let newest = 0;
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (!item.isFile()) continue;
      const info = await stat(join(dir, item.name));
      parts.push(`${item.name}:${info.size}:${Math.round(info.mtimeMs)}`);
      newest = Math.max(newest, info.mtimeMs);
    }
    return { value: parts.sort().join('|'), newest };
  }

  private async scanNow(): Promise<void> {
    if (this.stopped) return;
    const found = await this.findPackages(this.dir);
    const rels = found.map(item => this.rel(item));
    const homes = new Set(this.store.releases().map(release => release.folder).filter((value): value is string => !!value));
    const ordered = [...found].sort((a, b) => Number(homes.has(this.rel(b))) - Number(homes.has(this.rel(a))) || this.rel(a).localeCompare(this.rel(b), 'pt-BR'));
    const claimed = new Map<string, string>();
    const next = new Map<string, Cached>();
    const change: FolderChange = { imported: [], problems: [] };
    let waiting = false; let changed = false;

    for (const dir of ordered) {
      const rel = this.rel(dir);
      const previous = this.entries.get(rel);
      let sig: { value: string; newest: number };
      try { sig = await this.signature(dir); } catch { continue; }
      const settling = !homes.has(rel) && Date.now() - sig.newest < SETTLE_MS;
      if (settling) {
        waiting = true;
        const entry: FolderPackage = { path: rel, status: 'waiting', message: 'Copiando arquivos… a validação começa quando a cópia terminar.', updatedAt: new Date().toISOString() };
        next.set(rel, { signature: sig.value, generation: this.generation, entry, key: null });
        if (!previous || previous.entry.status !== 'waiting') changed = true;
        continue;
      }
      const reusable = previous && previous.signature === sig.value && previous.entry.status !== 'waiting' &&
        (previous.entry.status === 'synced' || previous.entry.status === 'imported'
          ? !!previous.entry.releaseId && !!this.store.get(previous.entry.releaseId)
          : previous.generation === this.generation);
      if (reusable) {
        next.set(rel, { ...previous, entry: previous.entry.status === 'imported' ? { ...previous.entry, status: 'synced', message: 'Sincronizado com o catálogo.' } : previous.entry });
        if (previous.key) claimed.set(previous.key, rel);
        continue;
      }
      const { entry, key } = await this.inspect(dir, rel, claimed);
      next.set(rel, { signature: sig.value, generation: this.generation, entry, key });
      if (!previous || previous.entry.status !== entry.status || previous.entry.message !== entry.message || previous.entry.releaseId !== entry.releaseId) changed = true;
      if (entry.status === 'imported') change.imported.push({ productName: entry.productName ?? '', version: entry.version ?? '', path: rel });
      if ((entry.status === 'conflict' || entry.status === 'invalid') && (!previous || previous.entry.message !== entry.message)) {
        change.problems.push({ path: rel, message: entry.message, status: entry.status });
        this.store.audit(entry.status === 'conflict' ? 'folder.conflict' : 'folder.invalid', `${rel} • ${entry.message}`);
      }
    }
    for (const rel of this.entries.keys()) if (!rels.includes(rel)) changed = true;
    this.entries = next;
    this.lastScan = new Date().toISOString();
    if (waiting) this.schedule(SETTLE_MS + 500);
    if (changed || change.imported.length) this.onChange(change);
  }

  private async inspect(dir: string, rel: string, claimed: Map<string, string>): Promise<{ entry: FolderPackage; key: string | null }> {
    const context: { key: string | null } = { key: null };
    const entry = await this.inspectPackage(dir, rel, claimed, context);
    return { entry, key: context.key };
  }

  private async inspectPackage(dir: string, rel: string, claimed: Map<string, string>, context: { key: string | null }): Promise<FolderPackage> {
    const now = new Date().toISOString();
    const base = { path: rel, updatedAt: now };
    let manifestJson: unknown; let manifest: z.infer<typeof manifestSchema>;
    try {
      manifestJson = JSON.parse((await readFile(join(dir, 'ploader.json'), 'utf8')).replace(/^﻿/, ''));
      manifest = manifestSchema.parse(manifestJson);
    } catch (error) { return { ...base, status: 'invalid', message: 'ploader.json inválido: ' + problemText(error) }; }
    const version = semver.valid(manifest.version);
    if (!version) return { ...base, status: 'invalid', productName: manifest.name, message: `Versão "${manifest.version}" inválida. Use SemVer, por exemplo 1.2.0 ou 1.3.0-beta.1.` };

    let side: z.infer<typeof sidecarSchema> = {};
    try { side = sidecarSchema.parse(JSON.parse((await readFile(join(dir, 'premium.json'), 'utf8')).replace(/^﻿/, ''))); } catch { /* sem premium.json */ }
    const products = this.store.products();
    const stem = rel.split('/')[0].replace(/[_-]v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/i, '');
    const slug = slugify(stem) || slugify(manifest.name);
    const known = (side.productId ? products.find(item => item.id === side.productId) : undefined) ??
      products.find(item => item.id === slug) ?? products.find(item => item.name.trim().toLowerCase() === manifest.name.trim().toLowerCase());
    let meta: PackageMeta;
    try {
      const parsed = metadataSchema.parse({ productId: side.productId ?? known?.id ?? slug, productName: side.productName ?? known?.name ?? manifest.name,
        hardware: side.hardware ?? 'padrao', channel: side.channel ?? 'beta', notes: side.notes ?? '' });
      meta = parsed as PackageMeta;
    } catch (error) { return { ...base, status: 'invalid', productName: manifest.name, version, message: 'Identificação do produto inválida: ' + problemText(error) }; }
    const described = { ...base, productName: meta.productName, version, hardware: meta.hardware };

    const key = `${meta.productId}|${meta.hardware}|${version}`.toLowerCase();
    const other = claimed.get(key);
    if (other) return { ...described, status: 'conflict', message: `Versão duplicada: ${meta.productName} v${version} (HW ${meta.hardware}) já existe em FIRMWARE/${other}. Mantenha uma única pasta por versão.` };

    const existing = this.store.releases().find(item => item.productId === meta.productId && item.hardware === meta.hardware && item.version === version);
    if (existing) {
      const same = existing.artifacts.length === manifest.files.length &&
        manifest.files.every(file => existing.artifacts.some(artifact => artifact.name === file.file && artifact.sha256 === file.sha256.toLowerCase()));
      if (!same) return { ...described, releaseId: existing.id, status: 'conflict',
        message: `A versão ${version} de ${meta.productName} já existe com arquivos diferentes. Versões são imutáveis: use um novo número de versão ou exclua a antiga na Administração.` };
      if (existing.folder && existing.folder !== rel && existsSync(this.abs(existing.folder)))
        return { ...described, releaseId: existing.id, status: 'conflict', message: `Versão duplicada: já registrada em FIRMWARE/${existing.folder}. Remova esta cópia.` };
      if (existing.folder !== rel) { existing.folder = rel; this.store.update(existing); }
      claimed.set(key, rel); context.key = key;
      return { ...described, releaseId: existing.id, status: 'synced', message: 'Sincronizado com o catálogo.' };
    }

    const files = new Map<string, Uint8Array>();
    let current = '';
    try {
      for (const file of manifest.files) { current = safeName(file.file); files.set(current, await readFile(join(dir, current))); }
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      return { ...described, status: 'invalid', message: missing ? `Arquivo declarado no ploader.json não está na pasta: ${current}` : problemText(error) };
    }
    try {
      const release = await addRelease(this.root, this.store, meta, manifestJson, files, { folder: rel });
      claimed.set(key, rel); context.key = key;
      return { ...described, releaseId: release.id, status: 'imported', message: 'Detectado na pasta e enviado para a fila de engenharia.' };
    } catch (error) {
      return { ...described, status: 'invalid', message: problemText(error) };
    }
  }

  /** Grava um pacote Ploader completo (publicação pela interface). Retorna o caminho relativo. */
  async save(meta: PackageMeta, version: string, manifest: unknown, files: Map<string, Uint8Array>): Promise<string> {
    const rel = this.relPath(meta.productId, version, meta.hardware);
    const target = this.abs(rel);
    if (existsSync(target)) throw new Error(`Esta versão já existe na pasta FIRMWARE (${rel}).`);
    const temp = join(this.root, '.tmp-' + randomUUID());
    await mkdir(temp, { recursive: true });
    try {
      await writeFile(join(temp, 'ploader.json'), JSON.stringify(manifest, null, 2));
      for (const [name, bytes] of files) await writeFile(join(temp, safeName(name)), bytes);
      await writeFile(join(temp, 'premium.json'), JSON.stringify(meta, null, 2));
      await mkdir(dirname(target), { recursive: true });
      await rename(temp, target);
    } catch (error) { await rm(temp, { recursive: true, force: true }); throw error; }
    return rel;
  }

  /** Cria em FIRMWARE o pacote das versões que ainda só existem no catálogo interno. */
  async exportMissing(): Promise<number> {
    let total = 0;
    for (const release of this.store.releases()) {
      if (release.folder && existsSync(this.abs(release.folder))) continue;
      if (release.status === 'withdrawn') continue;
      try {
        const files = new Map<string, Uint8Array>();
        for (const artifact of release.artifacts) files.set(artifact.name, await readArtifact(this.root, release, artifact));
        const manifest = { name: release.productName, version: release.version, description: release.notes.slice(0, 8000), platform: release.platform,
          files: release.artifacts.map(artifact => ({ file: artifact.name, sha256: artifact.sha256, ...(artifact.address !== null ? { address: '0x' + artifact.address.toString(16) } : {}) })),
          [release.platform]: release.config };
        const meta: PackageMeta = { productId: release.productId, productName: release.productName, hardware: release.hardware, channel: release.channel, notes: release.notes };
        const target = this.abs(this.relPath(release.productId, release.version, release.hardware));
        if (existsSync(target)) continue;
        release.folder = await this.save(meta, release.version, manifest, files);
        this.store.update(release);
        total++;
      } catch { /* versão sem arquivos íntegros: continua sem pacote na pasta */ }
    }
    return total;
  }

  /** Exclui a versão do catálogo e move seus arquivos para .lixeira (recuperável). */
  async remove(release: Release, options: { purge?: boolean } = {}): Promise<{ trash: string | null }> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const trash = join(this.root, '.lixeira', `${stamp}_${release.productId}_${release.version}`);
    const folderPackage = release.folder && existsSync(this.abs(release.folder)) ? this.abs(release.folder) : null;
    const catalogs = ['repository', 'staging'].map(name => resolve(this.root, name, release.productId, release.hardware, release.version)).filter(item => existsSync(item));
    const move = async (from: string, name: string) => {
      if (options.purge) { await rm(from, { recursive: true, force: true }); return; }
      await mkdir(trash, { recursive: true });
      await rename(from, join(trash, name));
    };
    if (folderPackage) await move(folderPackage, 'pacote');
    for (const catalog of catalogs) {
      if (folderPackage) await rm(catalog, { recursive: true, force: true });
      else await move(catalog, 'catalogo');
    }
    if (!options.purge) { await mkdir(trash, { recursive: true }); await writeFile(join(trash, 'release.json'), JSON.stringify(release, null, 2)); }
    this.store.delete(release.id);
    for (const [path, item] of this.entries) if (item.entry.releaseId === release.id) this.entries.delete(path);
    if (folderPackage) await rmdir(dirname(folderPackage)).catch(() => {}); // remove a pasta do produto se ficou vazia
    this.invalidate();
    return { trash: options.purge ? null : relative(this.root, trash).split(sep).join('/') };
  }
}
