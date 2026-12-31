import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import semver from 'semver';
import type { AuditEvent, Evidence, Product, Release, ScanResult } from '../shared/types.ts';
import { compatibleChip } from '../shared/esp.ts';
import { recognizeKnownBuild } from './known-builds.ts';

export class Store {
  db: DatabaseSync;
  constructor(root: string) {
    mkdirSync(join(root, 'data'), { recursive: true });
    this.db = new DatabaseSync(join(root, 'data', 'firmware.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS releases(id TEXT PRIMARY KEY, product TEXT NOT NULL, hardware TEXT NOT NULL, version TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(product, hardware, version));
      CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, action TEXT NOT NULL, detail TEXT NOT NULL, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_releases_product ON releases(product);`);
  }
  releases(): Release[] {
    return this.db.prepare('SELECT payload FROM releases').all().map(row => JSON.parse(String(row.payload)) as Release)
      .sort((a, b) => semver.rcompare(a.version, b.version) || b.createdAt.localeCompare(a.createdAt));
  }
  products(): Product[] {
    const products = new Map<string, Product>();
    for (const release of this.releases()) {
      const product = products.get(release.productId) ?? { id: release.productId, name: release.productName, platform: release.platform, chip: release.chip, releases: [] };
      product.releases.push(release); products.set(product.id, product);
    }
    return [...products.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }
  get(id: string): Release | undefined {
    const row = this.db.prepare('SELECT payload FROM releases WHERE id=?').get(id);
    return row ? JSON.parse(String(row.payload)) as Release : undefined;
  }
  insert(release: Release): void {
    const existing = this.releases().filter(item => item.productId === release.productId);
    if (existing.some(item => item.platform !== release.platform || item.chip !== release.chip)) throw new Error('A plataforma e o chip de um produto são imutáveis. Crie outro produto.');
    this.db.prepare('INSERT INTO releases(id,product,hardware,version,payload) VALUES(?,?,?,?,?)')
      .run(release.id, release.productId, release.hardware, release.version, JSON.stringify(release));
    this.audit(release.status === 'pending' ? 'release.staged' : 'release.imported', `${release.productName} • ${release.version} • ${release.channel}`);
  }
  update(release: Release): void {
    this.db.prepare('UPDATE releases SET payload=? WHERE id=?').run(JSON.stringify(release), release.id);
  }
  delete(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM releases WHERE id=?').run(id).changes) > 0;
  }
  setting(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key=?').get(key);
    return row ? String(row.value) : undefined;
  }
  setSetting(key: string, value: string | null): void {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE key=?').run(key);
    else this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  }
  audit(action: string, detail: string): void {
    this.db.prepare('INSERT INTO events(action,detail,created) VALUES(?,?,?)').run(action, detail.slice(0, 1200), new Date().toISOString());
  }
  events(): AuditEvent[] {
    return this.db.prepare('SELECT id,action,detail,created AS createdAt FROM events ORDER BY id DESC LIMIT 100').all() as unknown as AuditEvent[];
  }
  close(): void { this.db.close(); }
}

export function checkForUpdate(releases: Release[], evidence: Evidence): ScanResult {
  const response = (status: ScanResult['status'], message: string, installed: Release | null = null, latest: Release | null = null): ScanResult => ({ status, message, installed, latest, evidence });
  if ((evidence.appCount ?? 1) > 1 && !evidence.active) return response('ambiguous', 'Há múltiplas partições de aplicação. A versão em execução não foi confirmada; atualização bloqueada.');
  const hash = evidence.descriptor?.elfSha256?.toLowerCase();
  if (!hash) return response('unknown', 'O equipamento não forneceu uma identificação de build verificável. Não é seguro escolher um firmware automaticamente.');
  const matching = releases.filter(release => release.status === 'published' && release.embedded?.elfSha256 === hash && compatibleChip(evidence.chip, release.chip));
  if (!matching.length) {
    const known = recognizeKnownBuild(releases, evidence);
    if (known) matching.push(known.installed);
  }
  const families = new Set(matching.map(release => `${release.productId}:${release.hardware}`));
  if (families.size > 1) return response('ambiguous', 'Este build pertence a mais de um produto ou revisão no repositório. Corrija o catálogo antes de atualizar.');
  if (matching.length === 0) return response('unknown', 'Build não cadastrado. Importe a versão instalada para associar corretamente este equipamento ao produto.');
  const installed = matching.sort((a, b) => semver.rcompare(a.version, b.version))[0];
  if (new Set(matching.map(release => release.version)).size > 1) return response('ambiguous', 'O mesmo build foi cadastrado com versões diferentes. A identificação exige revisão do catálogo.');
  const latest = releases.filter(release => release.embedded && release.productId === installed.productId && release.hardware === installed.hardware &&
      release.channel === 'stable' && release.status === 'published' && compatibleChip(release.chip, evidence.chip))
    .sort((a, b) => semver.rcompare(a.version, b.version))[0] ?? null;
  if (evidence.reinstall) {
    if (installed.status !== 'published' || installed.channel !== 'stable' || !installed.embedded) return response('withdrawn', 'A versão instalada não está publicada como estável; regravação bloqueada.', installed, latest);
    return response('repair', `Regravação da mesma versão v${installed.version} solicitada.`, installed, installed);
  }
  if (!latest) return response('unknown', 'Nenhuma versão estável publicada para esta revisão de hardware.', installed);
  if (semver.gt(latest.version, installed.version)) return response('update', 'Uma versão estável mais recente está disponível para este equipamento.', installed, latest);
  if (installed.status === 'withdrawn') return response('withdrawn', 'A versão instalada foi retirada. Nenhum downgrade será aplicado automaticamente.', installed, latest);
  if (semver.lt(latest.version, installed.version)) return response('ahead', 'O dispositivo está à frente da versão estável. Downgrade automático bloqueado.', installed, latest);
  return response('current', 'O dispositivo está com a versão estável mais recente.', installed, latest);
}

export const releaseId = () => randomUUID();
