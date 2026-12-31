import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync } from 'node:crypto';
process.env.FW_LOGIN_MAX = '200';
const { createApp } = await import('../server/app.ts');

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('0000000d49484452', 'hex'), Buffer.alloc(32, 1)]);
const multipart = (name: string, data: Buffer) => {
  const boundary = '----fwtest';
  return { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), data, Buffer.from(`\r\n--${boundary}--\r\n`)]) };
};

test('logo, ícone e pasta de firmwares são editáveis só pela administração e persistem', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fw-settings-'));
  const other = await mkdtemp(join(tmpdir(), 'fw-other-'));
  await mkdir(join(root, '.secrets'));
  await cp(join(import.meta.dirname, '..', 'assets'), join(root, 'assets'), { recursive: true });
  await writeFile(join(root, '.secrets', 'admin.json'), JSON.stringify({ username: 'admin', salt: 's', hash: scryptSync('test-password', 's', 64).toString('hex') }));
  const base = { 'x-fw-request': '1', origin: 'http://127.0.0.1:8791' };
  let current = await createApp(root, false, { firmwareDir: join(root, 'FIRMWARE') });
  const login = async (app: typeof current.app, username: string, password: string) => String((await app.inject({ method: 'POST', url: '/api/login', headers: base, payload: { username, password } })).headers['set-cookie']).split(';')[0];
  try {
    let app = current.app;
    let admin = await login(app, 'admin', 'test-password');
    const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown, cookie = admin, extra: Record<string, string> = {}) => app.inject({ method, url, headers: { ...base, ...extra, cookie }, payload: payload as object });

    // imagens padrão públicas (a tela de login e a aba do navegador usam antes de entrar)
    for (const kind of ['logo', 'icon']) {
      const res = await app.inject({ method: 'GET', url: `/brand/${kind}` });
      assert.equal(res.statusCode, 200); assert.equal(res.headers['content-type'], 'image/png');
      assert.equal((await app.inject({ method: 'GET', url: `/brand/${kind}`, headers: { 'if-none-match': String(res.headers.etag) } })).statusCode, 304);
    }
    assert.equal((await app.inject({ method: 'GET', url: '/brand/segredo' })).statusCode, 404);

    // perfis sem acesso administrativo não alteram nada
    await call('POST', '/api/users', { username: 'tec', name: 'Tecnico Teste', document: '529.982.247-25', role: 'tecnico', password: 'Senha#Forte1' });
    const tec = await login(app, 'tec', 'Senha#Forte1');
    assert.equal((await call('GET', '/api/admin/settings', undefined, tec)).statusCode, 403);
    assert.equal((await call('POST', '/api/admin/settings/folder', { dir: other }, tec)).statusCode, 403);
    const sent = multipart('x.png', png);
    assert.equal((await call('POST', '/api/admin/brand/logo', sent.payload as never, tec, sent.headers)).statusCode, 403);

    // logo: valida o conteúdo, troca e restaura
    const bad = multipart('x.png', Buffer.from('<svg onload=alert(1)></svg>'));
    assert.equal((await call('POST', '/api/admin/brand/logo', bad.payload as never, admin, bad.headers)).statusCode, 400);
    assert.equal((await call('POST', '/api/admin/brand/logo', sent.payload as never, admin, sent.headers)).statusCode, 200);
    assert.equal((await call('GET', '/api/admin/settings')).json().brand.logo.custom, true);
    assert.equal(Buffer.compare(Buffer.from((await app.inject({ method: 'GET', url: '/brand/logo' })).rawPayload), png), 0);
    assert.equal((await call('DELETE', '/api/admin/brand/logo')).statusCode, 200);
    assert.equal((await call('GET', '/api/admin/settings')).json().brand.logo.custom, false);

    // pasta: validações
    const initial = (await call('GET', '/api/admin/settings')).json().folder;
    assert.equal(initial.custom, false);
    for (const dir of ['firmwares', join(root, 'data'), join(root, '.secrets'), root, 'C:\\', join(other, 'nao-existe')]) assert.equal((await call('POST', '/api/admin/settings/folder', { dir })).statusCode, 400, dir);
    // pasta: troca em execução, importa o que houver e persiste
    const changed = await call('POST', '/api/admin/settings/folder', { dir: join(other, 'novos'), create: true });
    assert.equal(changed.statusCode, 200);
    assert.equal(changed.json().dir.toLowerCase(), join(other, 'novos').toLowerCase());
    assert.equal((await call('GET', '/api/admin/folder')).json().dir.toLowerCase(), join(other, 'novos').toLowerCase());
    assert.equal((await call('GET', '/api/admin/settings')).json().folder.custom, true);
    await app.close();
    current = await createApp(root, false, { firmwareDir: join(root, 'FIRMWARE') });
    app = current.app; admin = await login(app, 'admin', 'test-password');
    assert.equal((await call('GET', '/api/admin/folder')).json().dir.toLowerCase(), join(other, 'novos').toLowerCase(), 'a escolha sobrevive ao reinício');
    // restaurar o padrão
    const reset = await call('POST', '/api/admin/settings/folder', { dir: null });
    assert.equal(reset.statusCode, 200); assert.equal(reset.json().dir.toLowerCase(), initial.defaultDir.toLowerCase());
    assert.equal((await call('GET', '/api/admin/settings')).json().folder.custom, false);
  } finally { await current.app.close(); await rm(root, { recursive: true, force: true }); await rm(other, { recursive: true, force: true }); }
});
