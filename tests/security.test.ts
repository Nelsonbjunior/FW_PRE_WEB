import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync } from 'node:crypto';
process.env.FW_LOGIN_MAX = '200';
const { createApp } = await import('../server/app.ts');

test('cabeçalhos, host, origem cruzada e bloqueio progressivo de senha', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fw-sec-'));
  await mkdir(join(root, '.secrets'));
  await cp(join(import.meta.dirname, '..', 'assets'), join(root, 'assets'), { recursive: true });
  await writeFile(join(root, '.secrets', 'admin.json'), JSON.stringify({ username: 'admin', salt: 's', hash: scryptSync('test-password', 's', 64).toString('hex') }));
  const { app } = await createApp(root, false, { firmwareDir: join(root, 'FIRMWARE') });
  const base = { 'x-fw-request': '1', origin: 'http://127.0.0.1:8791' };
  try {
    const health = await app.inject({ url: '/api/health' });
    assert.equal(health.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(health.headers['cross-origin-resource-policy'], 'same-origin');
    assert.match(String(health.headers['content-security-policy']), /object-src 'none'/);
    assert.equal((await app.inject({ url: '/api/health', headers: { host: 'evil.example.com' } })).statusCode, 421);
    assert.equal((await app.inject({ method: 'POST', url: '/api/login', headers: { ...base, 'sec-fetch-site': 'cross-site' }, payload: { username: 'admin', password: 'x' } })).statusCode, 403);
    // 5 erros seguidos da mesma conta e origem → bloqueio temporário, mesmo com a senha certa
    for (let i = 0; i < 5; i++) assert.equal((await app.inject({ method: 'POST', url: '/api/login', headers: base, payload: { username: 'admin', password: 'errada' + i } })).statusCode, 401);
    const locked = await app.inject({ method: 'POST', url: '/api/login', headers: base, payload: { username: 'admin', password: 'test-password' } });
    assert.equal(locked.statusCode, 429); assert.ok(Number(locked.headers['retry-after']) > 0);
    // outra conta não é afetada
    assert.equal((await app.inject({ method: 'POST', url: '/api/login', headers: base, payload: { username: 'outra', password: 'x' } })).statusCode, 401);
  } finally { await app.close(); }
});
