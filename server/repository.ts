import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, rm, rename } from 'node:fs/promises';
import { join, basename, resolve, sep } from 'node:path';
import { z } from 'zod';
import semver from 'semver';
import { normalizeChip, readEspDescriptor } from '../shared/esp.ts';
import type { Artifact, Release } from '../shared/types.ts';
import { Store, releaseId } from './store.ts';

const fileSchema = z.object({ file: z.string().min(1).max(160), sha256: z.string().regex(/^[a-fA-F0-9]{64}$/), offset: z.union([z.string(), z.number()]).optional(), address: z.union([z.string(), z.number()]).optional() });
export const manifestSchema = z.object({ name: z.string().min(1).max(160), version: z.string().max(64), description: z.string().max(8000).optional(), platform: z.enum(['esp', 'avr', 'jlink']),
  files: z.array(fileSchema).min(1).max(12), esp: z.record(z.string(), z.unknown()).optional(), avr: z.record(z.string(), z.unknown()).optional(), jlink: z.record(z.string(), z.unknown()).optional() });
export const metadataSchema = z.object({ productId: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,79}$/), productName: z.string().min(2).max(160),
  hardware: z.string().regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,38}[a-zA-Z0-9_-])?$/).default('padrao'), channel: z.enum(['stable', 'beta']).default('beta'), notes: z.string().max(12000).default('') });
export type UploadMetadata = z.input<typeof metadataSchema>;
export const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
export const slugify = (name: string) => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

export function safeName(name: string): string {
  if (!name || name.includes('..') || /[/\\:\x00-\x1f]/.test(name) || basename(name) !== name) throw new Error('Nome de arquivo inválido no pacote. Use arquivos diretamente na pasta do manifesto.');
  return name;
}

function validateHex(bytes: Uint8Array): void {
  const lines = new TextDecoder().decode(bytes).trim().split(/\r?\n/);
  let eof = false;
  for (const line of lines) {
    if (!/^:[\da-f]+$/i.test(line) || line.length < 11 || line.length % 2 !== 1) throw new Error('Arquivo Intel HEX inválido.');
    const record = Buffer.from(line.slice(1), 'hex');
    if (record.length !== record[0] + 5 || record.reduce((a, b) => a + b, 0) % 256 !== 0) throw new Error('Checksum Intel HEX inválido.');
    if (eof) throw new Error('Dados após o fim do Intel HEX.');
    if (record[3] === 1) eof = true;
  }
  if (!eof) throw new Error('Intel HEX sem registro de fim.');
}

export async function addRelease(root: string, store: Store, metadata: UploadMetadata, manifestInput: unknown, uploads: Map<string, Uint8Array>, options: { folder?: string } = {}): Promise<Release> {
  const meta = metadataSchema.parse(metadata);
  const manifest = manifestSchema.parse(manifestInput);
  const version = semver.valid(manifest.version);
  if (!version) throw new Error('A versão deve seguir SemVer, por exemplo 1.2.0 ou 1.3.0-beta.1.');
  if (meta.channel === 'stable' && semver.prerelease(version)) throw new Error('Versões de pré-lançamento devem estar no canal beta.');
  if (store.releases().some(item => item.productId === meta.productId && item.version === version && item.hardware === meta.hardware)) throw new Error('Esta versão já existe. As versões são imutáveis; publique uma nova versão.');
  const config = manifest[manifest.platform] ?? {};
  const chip = String(config.chip ?? config.device ?? config.mcu ?? '');
  if (!chip || chip.length > 80) throw new Error('Informe o chip/dispositivo no manifesto.');
  const release: Release = { id: releaseId(), productId: meta.productId, productName: meta.productName, hardware: meta.hardware,
    version, platform: manifest.platform, chip, channel: meta.channel, status: 'pending', notes: meta.notes || manifest.description || '',
    createdAt: new Date().toISOString(), artifacts: [], config, ...(options.folder ? { folder: options.folder } : {}) };
  const names = new Set<string>();
  let total = 0;
  for (const file of manifest.files) {
    const name = safeName(file.file);
    if (names.has(name)) throw new Error('Arquivo repetido no manifesto.');
    names.add(name);
    const bytes = uploads.get(name);
    if (!bytes || !bytes.length) throw new Error(`Arquivo ausente ou vazio: ${name}`);
    total += bytes.length;
    if (total > 64 * 1024 * 1024 || bytes.length > 16 * 1024 * 1024) throw new Error('Pacote excede o limite de tamanho.');
    const hash = sha256(bytes);
    if (hash !== file.sha256.toLowerCase()) throw new Error(`SHA-256 não confere: ${name}`);
    if (/\.(hex|ihex|ihx)$/i.test(name)) validateHex(bytes);
    const rawAddress = file.offset ?? file.address;
    const address = rawAddress === undefined ? null : Number(rawAddress);
    if (address !== null && (!Number.isSafeInteger(address) || address < 0 || address + bytes.length > 0x1000000)) throw new Error('Endereço de flash inválido.');
    if (manifest.platform === 'esp' && address === null) throw new Error('Arquivos ESP exigem endereço de gravação.');
    const descriptor = readEspDescriptor(bytes);
    const artifact: Artifact = { name, size: bytes.length, sha256: hash, address, key: hash + '.bin', ...(descriptor ? { descriptor } : {}) };
    release.artifacts.push(artifact);
    if (descriptor) {
      const chipIds: Record<string, number> = { esp32: 0, esp32s2: 2, esp32c3: 5, esp32s3: 9, esp32c2: 12, esp32c6: 13, esp32h2: 16, esp32p4: 18, esp32c61: 20, esp32c5: 23 };
      const expectedId = chipIds[normalizeChip(chip)];
      if (expectedId !== undefined && descriptor.chipId !== expectedId) throw new Error('O chip do binário não corresponde ao chip declarado no manifesto.');
      if (release.embedded) throw new Error('Pacotes com múltiplas aplicações precisam ser separados por versão.');
      release.embedded = descriptor;
    }
  }
  if (release.platform === 'esp') {
    const ordered = [...release.artifacts].sort((a, b) => a.address! - b.address!);
    for (let i = 1; i < ordered.length; i++) {
      const previous = ordered[i - 1];
      if (ordered[i].address! < Math.ceil((previous.address! + previous.size) / 4096) * 4096) throw new Error('Arquivos com setores de apagamento sobrepostos.');
    }
  }
  const storage = release.status === 'pending' ? 'staging' : 'repository';
  const storageRoot = resolve(root, storage);
  const finalDir = resolve(storageRoot, meta.productId, meta.hardware, version);
  if (!finalDir.startsWith(storageRoot + sep)) throw new Error('Destino fora do repositório.');
  const tempDir = finalDir + '.' + release.id + '.tmp';
  await mkdir(tempDir, { recursive: true });
  try {
    for (const artifact of release.artifacts) await writeFile(join(tempDir, artifact.key), uploads.get(artifact.name)!);
    await writeFile(join(tempDir, 'release.json'), JSON.stringify(release, null, 2));
    await rename(tempDir, finalDir);
    try { store.insert(release); } catch (error) { await rm(finalDir, { recursive: true, force: true }); throw error; }
  } catch (error) { await rm(tempDir, { recursive: true, force: true }); throw error; }
  return release;
}

export async function readArtifact(root: string, release: Release, artifact: Artifact): Promise<Buffer> {
  const storageRoot = release.status === 'pending' ? 'staging' : 'repository';
  const location = resolve(root, storageRoot, release.productId, release.hardware, release.version, artifact.key);
  if (!location.startsWith(resolve(root, storageRoot) + sep)) throw new Error('Caminho inválido.');
  const bytes = await readFile(location);
  if (bytes.length !== artifact.size || sha256(bytes) !== artifact.sha256) throw new Error('Integridade do arquivo no servidor não confere. Download bloqueado.');
  return bytes;
}
