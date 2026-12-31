import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync } from 'node:crypto';
import { createApp } from '../server/app.ts';

test('API protege catálogo, sessão, CSRF, uploads, cookies e registros', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fw-api-'));
  await mkdir(join(root, '.secrets'));
  await writeFile(join(root, '.secrets', 'admin.json'), JSON.stringify({ username: 'admin', salt: 'test-salt', hash: scryptSync('test-password', 'test-salt', 64).toString('hex') }));
  const { app, store } = await createApp(root, false);
  try {
    assert.equal((await app.inject({ method: 'GET', url: '/api/health' })).statusCode, 200);
    for (const url of ['/api/catalog', '/api/events', '/api/me', '/api/releases/any/files/file']) assert.equal((await app.inject({ method: 'GET', url })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/login', payload: { username: 'admin', password: 'test-password' } })).statusCode, 403);
    const headers = { 'x-fw-request': '1', origin: 'http://127.0.0.1:8791' };
    assert.equal((await app.inject({ method: 'POST', url: '/api/login', headers: { ...headers, origin: 'https://evil.example' }, payload: { username: 'admin', password: 'test-password' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'POST', url: '/api/login', headers, payload: { username: 'admin', password: 'bad' } })).statusCode, 401);
    const login = await app.inject({ method: 'POST', url: '/api/login', headers, payload: { username: 'admin', password: 'test-password' } });
    assert.equal(login.statusCode, 200);
    assert.match(String(login.headers['set-cookie']), /HttpOnly/i); assert.match(String(login.headers['set-cookie']), /SameSite=Strict/i);
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    assert.equal((await app.inject({ method: 'GET', url: '/api/catalog', headers: { cookie } })).statusCode, 200);
    const unknown = await app.inject({ method: 'POST', url: '/api/check', headers: { ...headers, cookie }, payload: { chip: 'esp32s3', appCount: 1 } });
    assert.equal(unknown.json().status, 'unknown');
    const horimeterId = '1839479f-4842-4d26-b0e9-8b0c28a4b199';
    const targetDescriptor = { version: 'fd24138', project: 'horimeter', elfSha256: '64a73f1d55d1fed12eedc711a32e847be3184846c85318db30f2ecde957a3a7a', idf: 'v5.4', date: '', chipId: 0 };
    const approved = { id: horimeterId, productId: '020-horimetro_triel', productName: 'Horimetro TRIEL', version: '2.0.1', platform: 'esp', chip: 'esp32', hardware: '2.0.1', channel: 'stable', status: 'published', notes: '', createdAt: '',
      embedded: targetDescriptor, artifacts: [{ name: 'horimeter.bin', size: 1, sha256: 'a'.repeat(64), address: 0x10000, key: 'app', descriptor: targetDescriptor }], config: {},
      engineeringApproval: { validatedBy: 'admin', validatedAt: '2026-11-04T16:06:11Z' } };
    store.db.prepare('INSERT INTO releases(id,product,hardware,version,payload) VALUES(?,?,?,?,?)').run(horimeterId, approved.productId, approved.hardware, approved.version, JSON.stringify(approved));
    const unknownHorimeter = { chip: 'esp32', appCount: 1, partitionAddress: 0x10000, descriptor: { ...targetDescriptor, version: 'local-dirty', elfSha256: 'b'.repeat(64) } };
    const eligibility = (evidence: typeof unknownHorimeter, recovery: boolean) => app.inject({ method: 'POST', url: '/api/critical/eligibility', headers: { ...headers, cookie }, payload: { releaseId: horimeterId, evidence, recovery } });
    assert.equal((await eligibility(unknownHorimeter, false)).statusCode, 400);
    assert.equal((await eligibility(unknownHorimeter, true)).statusCode, 200);
    assert.equal((await eligibility({ ...unknownHorimeter, descriptor: { ...unknownHorimeter.descriptor, project: 'other' } }, true)).statusCode, 400);
    assert.equal((await eligibility({ ...unknownHorimeter, partitionAddress: 0x20000 }, true)).statusCode, 400);
    const ota = await app.inject({ method: 'POST', url: '/api/check', headers: { ...headers, cookie }, payload: { chip: 'esp32s3', appCount: 2, active: true } });
    assert.equal(ota.json().status, 'ambiguous');
    const invalid = await app.inject({ method: 'POST', url: '/api/check', headers: { ...headers, cookie }, payload: { chip: '', descriptor: {} } });
    assert.equal(invalid.statusCode, 400);
    assert.equal((await app.inject({ method: 'POST', url: '/api/releases/unknown/channel', headers: { ...headers, cookie }, payload: { channel: 'stable' } })).statusCode, 404);
    assert.ok(store.events().length >= 2);
    assert.match(String(unknown.headers['permissions-policy']), /serial=\(self\)/);
    assert.equal(unknown.headers['cache-control'], 'no-store');
    assert.equal((await app.inject({ method: 'POST', url: '/api/logout', headers: { ...headers, cookie }, payload: {} })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: '/api/catalog', headers: { cookie } })).statusCode, 401);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
