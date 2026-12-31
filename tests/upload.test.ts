import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync } from 'node:crypto';
import { createApp } from '../server/app.ts';
import { sha256 } from '../server/repository.ts';

test('publicação multipart, download, promoção, imutabilidade e retirada funcionam pela API', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fw-upload-'));
  await mkdir(join(root, '.secrets'));
  await writeFile(join(root, '.secrets', 'admin.json'), JSON.stringify({ username: 'admin', salt: 'salt', hash: scryptSync('test-password', 'salt', 64).toString('hex') }));
  const { app } = await createApp(root, false);
  try {
    const headers = { 'x-fw-request': '1', origin: 'http://127.0.0.1:8791' };
    const login = await app.inject({ method: 'POST', url: '/api/login', headers, payload: { username: 'admin', password: 'test-password' } });
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const bytes = Buffer.alloc(512); bytes[0] = 0xe9; bytes.writeUInt16LE(9, 12); bytes.writeUInt32LE(0xabcd5432, 32); bytes.write('1.0.0', 48); bytes.write('test', 80); bytes.fill(0x34, 176, 208);
    const upload = async (version: string, corrupt = false) => {
      const form = new FormData();
      form.set('metadata', JSON.stringify({ productId: 'teste-api', productName: 'Teste API', channel: 'beta', hardware: 'rev-a' }));
      form.set('manifest', JSON.stringify({ name: 'Teste', version, platform: 'esp', esp: { chip: 'esp32s3' }, files: [{ file: 'app.bin', offset: '0x10000', sha256: sha256(bytes) }] }));
      form.set('file', new Blob([Uint8Array.from(corrupt ? Buffer.alloc(512) : bytes).buffer]), 'app.bin');
      const request = new Request('http://localhost/api/releases', { method: 'POST', body: form });
      return app.inject({ method: 'POST', url: '/api/admin/releases', headers: { ...headers, cookie, 'content-type': request.headers.get('content-type')! }, payload: Buffer.from(await request.arrayBuffer()) });
    };
    const response = await upload('1.0.0'); assert.equal(response.statusCode, 201, response.body);
    const release = response.json().release as { id: string; artifacts: { key: string }[] };
    assert.equal((await upload('1.0.0')).statusCode, 400);
    assert.equal((await upload('2.0.0', true)).statusCode, 400);
    const fileUrl = `/api/releases/${release.id}/files/${release.artifacts[0].key}`;
    assert.equal((await app.inject({ method: 'GET', url: fileUrl, headers: { cookie } })).statusCode, 404,
      'pacotes pendentes da engenharia nao podem ser baixados');
    const approved = await app.inject({ method: 'POST', url: `/api/releases/${release.id}/engineering-approve`, headers: { ...headers, cookie }, payload: {} });
    assert.equal(approved.statusCode, 200, approved.body);
    const download = await app.inject({ method: 'GET', url: fileUrl, headers: { cookie } });
    assert.equal(download.statusCode, 200); assert.deepEqual(download.rawPayload, bytes); assert.equal(download.headers['x-firmware-sha256'], sha256(bytes));
    const promoted = await app.inject({ method: 'POST', url: `/api/releases/${release.id}/channel`, headers: { ...headers, cookie }, payload: { channel: 'stable' } });
    assert.equal(promoted.statusCode, 200); assert.equal(promoted.json().release.channel, 'stable');
    const withdrawn = await app.inject({ method: 'POST', url: `/api/releases/${release.id}/withdraw`, headers: { ...headers, cookie }, payload: {} });
    assert.equal(withdrawn.statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: fileUrl, headers: { cookie } })).statusCode, 404);
    assert.equal((await app.inject({ method: 'GET', url: '/api/catalog', headers: { cookie } })).json().products[0].releases[0].status, 'withdrawn');
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
