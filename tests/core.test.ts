import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readEspDescriptor, readPartitionTable, compatibleChip, validateUpdateLayout } from '../shared/esp.ts';
import { checkForUpdate, Store } from '../server/store.ts';
import { addRelease, safeName, sha256, readArtifact } from '../server/repository.ts';
import type { EspDescriptor, Evidence, Release } from '../shared/types.ts';

const descriptor: EspDescriptor = { version: 'same-dirty', project: 'cea_max', elfSha256: '1'.repeat(64), idf: 'v5.4', date: '', chipId: 9 };
const release = (version: string, extra: Partial<Release> = {}): Release => ({ id: version, productId: 'tx-haramaq', productName: 'TX Haramaq', version,
  platform: 'esp', chip: 'esp32s3', hardware: 'padrao', channel: 'stable', status: 'published', notes: '', createdAt: '', artifacts: [], config: {}, embedded: descriptor, ...extra });
const evidence: Evidence = { chip: 'ESP32-S3', descriptor, appCount: 1 };

test('descritor ESP-IDF lê campos e hash no offset correto', () => {
  const bytes = Buffer.alloc(512); bytes[0] = 0xe9; bytes.writeUInt16LE(9, 12); bytes.writeUInt32LE(0xabcd5432, 32);
  bytes.write('0.4.0', 48); bytes.write('cea_max', 80); bytes.write('12:30:00', 112); bytes.write('Nov 4 2026', 128); bytes.write('v5.4', 144); bytes.fill(0x12, 176, 208);
  const result = readEspDescriptor(bytes)!;
  assert.equal(result.project, 'cea_max'); assert.equal(result.version, '0.4.0'); assert.equal(result.elfSha256, '12'.repeat(32)); assert.equal(result.chipId, 9);
  assert.equal(readEspDescriptor(Buffer.alloc(512)), null);
});
test('tabela de partições é validada e endereços fora do limite são rejeitados', () => {
  const bytes = Buffer.alloc(4096, 0xff); bytes.writeUInt16LE(0x50aa, 0); bytes[2] = 0; bytes[3] = 0; bytes.writeUInt32LE(0x10000, 4); bytes.writeUInt32LE(0x100000, 8); bytes.fill(0, 12, 28); bytes.write('factory', 12);
  assert.deepEqual(readPartitionTable(bytes), [{ address: 0x10000, size: 0x100000, label: 'factory', subtype: 0 }]);
  bytes.writeUInt32LE(0xfffffff0, 4); assert.throws(() => readPartitionTable(bytes), /limites/);
});
test('normalização de chip preserva a distinção entre ESP32 e ESP32-S3', () => {
  assert.ok(compatibleChip('ESP32-S3', 'esp32s3')); assert.ok(!compatibleChip('ESP32', 'esp32s3'));
});
test('atualização bloqueia migração de partições e aplicação que excede o espaço atual', () => {
  const table = Buffer.alloc(4096, 0xff); table.writeUInt16LE(0x50aa, 0); table[2] = 0; table[3] = 0; table.writeUInt32LE(0x10000, 4); table.writeUInt32LE(0x100000, 8);
  validateUpdateLayout(table, [{ data: table.subarray(0, 3072), address: 0x8000 }], 0x10000, 0x20000);
  assert.throws(() => validateUpdateLayout(table, [], 0x20000, 512), /layout/);
  assert.throws(() => validateUpdateLayout(table, [], 0x10000, 0x200000), /layout/);
  const changed = Buffer.from(table); changed[3] = 0x10;
  assert.throws(() => validateUpdateLayout(table, [{ data: changed, address: 0x8000 }], 0x10000, 512), /partições/);
});
test('atualização usa SemVer e o hash do build, não texto da versão interna', () => {
  const installed = release('1.2.0'); const latest = release('1.10.0', { embedded: { ...descriptor, elfSha256: '2'.repeat(64) } });
  const result = checkForUpdate([installed, latest], evidence); assert.equal(result.status, 'update'); assert.equal(result.latest?.version, '1.10.0');
});
test('dois produtos com o mesmo project_name e versão interna não se confundem', () => {
  const other = release('8.0.0', { productId: 'tx-triel', embedded: { ...descriptor, elfSha256: '3'.repeat(64) } });
  assert.equal(checkForUpdate([release('1.0.0'), other], evidence).installed?.productId, 'tx-haramaq');
});
test('beta, outra revisão e outro chip não são oferecidos automaticamente', () => {
  const candidates = [release('1.0.0'), release('2.0.0', { channel: 'beta', embedded: undefined }), release('3.0.0', { hardware: 'rev-b', embedded: undefined }), release('4.0.0', { chip: 'esp32', embedded: undefined })];
  assert.equal(checkForUpdate(candidates, evidence).status, 'current');
});
test('build desconhecido nunca recebe seleção automática por chip', () => {
  assert.equal(checkForUpdate([release('1.0.0')], { ...evidence, descriptor: { ...descriptor, elfSha256: 'f'.repeat(64) } }).status, 'unknown');
});
test('OTA ambíguo, hash duplicado em famílias e hash com versões diferentes bloqueiam atualização', () => {
  assert.equal(checkForUpdate([release('1.0.0')], { ...evidence, appCount: 2 }).status, 'ambiguous');
  assert.equal(checkForUpdate([release('1.0.0'), release('1.0.0', { productId: 'other' })], evidence).status, 'ambiguous');
  assert.equal(checkForUpdate([release('1.0.0'), release('2.0.0')], evidence).status, 'ambiguous');
});
test('versão retirada não é oferecida e downgrade não é automático', () => {
  assert.equal(checkForUpdate([release('1.0.0'), release('2.0.0', { status: 'withdrawn', embedded: undefined })], evidence).status, 'current');
  assert.equal(checkForUpdate([release('2.0.0', { channel: 'beta' }), release('1.0.0', { embedded: { ...descriptor, elfSha256: '2'.repeat(64) } })], evidence).status, 'ahead');
});
test('horimetro antigo reconhecido recebe somente o pacote aprovado V2.0.1', () => {
  const old = { ...descriptor, project: 'horimeter', version: 'ebbea29-dirty', chipId: 0,
    elfSha256: 'ec6af5d7ae9d19c0b2600f4a34ddedea68cd4130c5144fe9cec24b9ce938ef49' };
  const approvedHash = '64a73f1d55d1fed12eedc711a32e847be3184846c85318db30f2ecde957a3a7a';
  const approvedDescriptor = { ...old, version: 'fd24138', elfSha256: approvedHash };
  const target = release('2.0.1', { productId: '020-horimetro_triel', productName: 'Horimetro TRIEL', chip: 'esp32',
    hardware: '2.0.1', embedded: approvedDescriptor,
    artifacts: [{ name: 'horimeter.bin', size: 1, sha256: 'a'.repeat(64), address: 0x10000, key: 'app', descriptor: approvedDescriptor }],
    engineeringApproval: { validatedBy: 'admin', validatedAt: '2026-11-04T16:06:11Z' } });
  const oldEvidence: Evidence = { chip: 'ESP32', descriptor: old, appCount: 1, partitionAddress: 0x10000 };
  const result = checkForUpdate([target], oldEvidence);
  assert.equal(result.status, 'update');
  assert.equal(result.installed?.version, '2.0.0');
  assert.equal(result.latest?.id, target.id);
  assert.equal(checkForUpdate([target], { ...oldEvidence, partitionAddress: 0x20000 }).status, 'unknown');
  assert.equal(checkForUpdate([{ ...target, engineeringApproval: undefined }], oldEvidence).status, 'unknown');
  assert.equal(checkForUpdate([target], { ...oldEvidence, descriptor: { ...old, elfSha256: 'f'.repeat(64) } }).status, 'unknown');
});

test('caminhos de arquivo não permitem travessia de diretórios', () => {
  for (const name of ['../secret', 'a\\b.bin', 'C:secret', '..', '/etc/passwd']) assert.throws(() => safeName(name));
});
test('repositório persiste versões imutáveis e bloqueia arquivos alterados', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fw-core-')); const store = new Store(root);
  try {
    const data = Buffer.alloc(512); data[0] = 0xe9; data.writeUInt16LE(9, 12); data.writeUInt32LE(0xabcd5432, 32); data.fill(0x12, 176, 208); data.write('cea_max', 80);
    const manifest = { name: 'Teste', version: '1.0.0', platform: 'esp', esp: { chip: 'esp32s3' }, files: [{ file: 'app.bin', offset: '0x10000', sha256: sha256(data) }] };
    const metadata = { productId: 'teste', productName: 'Teste', channel: 'stable' as const };
    const saved = await addRelease(root, store, metadata, manifest, new Map([['app.bin', data]]));
    assert.equal(store.releases().length, 1); assert.deepEqual(await readArtifact(root, saved, saved.artifacts[0]), data);
    await assert.rejects(addRelease(root, store, metadata, manifest, new Map([['app.bin', data]])), /já existe/);
    await assert.rejects(addRelease(root, store, metadata, { ...manifest, version: '2.0.0' }, new Map([['app.bin', Buffer.alloc(512)]])), /SHA-256/);
    const file = join(root, 'staging', saved.productId, saved.hardware, saved.version, saved.artifacts[0].key);
    await writeFile(file, 'corrupted'); await assert.rejects(readArtifact(root, saved, saved.artifacts[0]), /Integridade/);
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});
test('manifests reais Haramaq e Triel têm fingerprint diferente apesar da mesma versão interna', async () => {
  const root = 'D:/PREMIUM/Ploader/Firmwares';
  const a = readEspDescriptor(await readFile(join(root, '032-TX_CEAMAX_HARAMAQ_V2_0.4.10/cea_max.bin')));
  const b = readEspDescriptor(await readFile(join(root, '032-TX_CEAMAX_TRIEL/cea_max.bin')));
  assert.ok(a && b); assert.notEqual(a.elfSha256, b.elfSha256);
});
