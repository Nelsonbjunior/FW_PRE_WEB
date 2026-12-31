import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync } from 'node:crypto';
process.env.FW_LOGIN_MAX = '200';
const { createApp } = await import('../server/app.ts');
import { documentKind, formatDocument, normalizeDocument, passwordStrong } from '../shared/users.ts';

test('CPF e CNPJ (numérico e alfanumérico) validam os dígitos verificadores', () => {
  assert.equal(documentKind('529.982.247-25'), 'CPF');
  assert.equal(documentKind('529.982.247-24'), null);
  assert.equal(documentKind('111.111.111-11'), null);
  assert.equal(documentKind('11.222.333/0001-81'), 'CNPJ');
  assert.equal(documentKind('11.222.333/0001-82'), null);
  assert.equal(documentKind('12.ABC.345/01DE-35'), 'CNPJ');
  assert.equal(documentKind('12.abc.345/01de-35'), 'CNPJ');
  assert.equal(documentKind('12.ABC.345/01DE-36'), null);
  assert.equal(normalizeDocument('12.abc.345/01de-35'), '12ABC34501DE35');
  assert.equal(formatDocument('52998224725'), '529.982.247-25');
  assert.equal(formatDocument('12ABC34501DE35'), '12.ABC.345/01DE-35');
});

test('senha forte exige tamanho, maiúscula, minúscula, número e símbolo', () => {
  assert.equal(passwordStrong('Abcdef1!gh'), true);
  for (const weak of ['abcdef1!gh', 'ABCDEF1!GH', 'Abcdefgh!!', 'Abcdefgh12', 'Abc1!', 'Abcdef 1!gh']) assert.equal(passwordStrong(weak), false, weak);
  assert.equal(passwordStrong('Maria.Silva1!', 'maria.silva'), false);
});

test('perfis: técnico e cliente fora da área administrativa; só administrador edita, bloqueia e exclui', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fw-users-'));
  await mkdir(join(root, '.secrets'));
  await writeFile(join(root, '.secrets', 'admin.json'), JSON.stringify({ username: 'admin', salt: 'salt', hash: scryptSync('test-password', 'salt', 64).toString('hex') }));
  const { app } = await createApp(root, false, { firmwareDir: join(root, 'FIRMWARE') });
  const headers = { 'x-fw-request': '1', origin: 'http://127.0.0.1:8791' };
  const login = async (username: string, password: string) => app.inject({ method: 'POST', url: '/api/login', headers, payload: { username, password } });
  const cookieOf = (response: Awaited<ReturnType<typeof login>>) => String(response.headers['set-cookie']).split(';')[0];
  const call = (cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, headers: { ...headers, cookie }, payload: payload as object });
  try {
    const admin = cookieOf(await login('admin', 'test-password'));
    const me = (await call(admin, 'GET', '/api/me')).json();
    assert.equal(me.role, 'administrador');
    const novo = (body: object) => call(admin, 'POST', '/api/users', { username: 'x', name: 'Fulano de Tal', document: '529.982.247-25', role: 'tecnico', password: 'Senha#Forte1', ...body });

    assert.equal((await novo({ username: 'ana', password: 'fraca' })).statusCode, 400);
    assert.equal((await novo({ username: 'ana', document: '111.111.111-11' })).statusCode, 400);
    const ana = await novo({ username: 'ana', role: 'tecnico' });
    assert.equal(ana.statusCode, 201);
    assert.equal(ana.json().user.document, '52998224725');
    assert.equal(JSON.stringify(ana.json()).includes('hash'), false);
    assert.equal((await novo({ username: 'ANA', document: '11.222.333/0001-81' })).statusCode, 400, 'usuário duplicado (sem diferenciar maiúsculas)');
    assert.equal((await novo({ username: 'outra' })).statusCode, 400, 'documento duplicado');
    const bia = await novo({ username: 'bia', document: '12.ABC.345/01DE-35', role: 'cliente' });
    assert.equal(bia.statusCode, 201);
    const gil = await novo({ username: 'gil', document: '11.222.333/0001-81', role: 'gerente' });
    assert.equal(gil.statusCode, 201);

    const tecnico = cookieOf(await login('ana', 'Senha#Forte1'));
    const cliente = cookieOf(await login('bia', 'Senha#Forte1'));
    const gerente = cookieOf(await login('gil', 'Senha#Forte1'));
    for (const cookie of [tecnico, cliente]) {
      assert.equal((await call(cookie, 'GET', '/api/catalog')).statusCode, 200);
      for (const [method, url] of [['GET', '/api/users'], ['GET', '/api/events'], ['GET', '/api/admin/folder'], ['POST', '/api/admin/folder/scan'], ['DELETE', '/api/admin/releases/x'], ['POST', '/api/releases/x/engineering-approve'], ['POST', '/api/releases/x/channel'], ['POST', '/api/releases/x/withdraw']] as const)
        assert.equal((await call(cookie, method, url, method === 'GET' ? undefined : {})).statusCode, 403, `${method} ${url}`);
    }
    assert.equal((await call(gerente, 'GET', '/api/users')).statusCode, 200);
    assert.equal((await call(gerente, 'GET', '/api/events')).statusCode, 200);
    assert.equal((await call(gerente, 'GET', '/api/admin/folder')).statusCode, 200);

    const criarComo = (cookie: string, body: object) => call(cookie, 'POST', '/api/users', { username: 'novo1', name: 'Pessoa Nova', document: '39053344705', role: 'cliente', password: 'Senha#Forte1', ...body });
    assert.equal((await criarComo(gerente, { role: 'administrador' })).statusCode, 403);
    assert.equal((await criarComo(gerente, { role: 'gerente' })).statusCode, 403);
    assert.equal((await criarComo(gerente, { role: 'tecnico' })).statusCode, 201);
    assert.equal((await criarComo(tecnico, {})).statusCode, 403);

    const anaId = ana.json().user.id as string;
    assert.equal((await call(gerente, 'PATCH', `/api/users/${anaId}`, { name: 'Ana X' })).statusCode, 403);
    assert.equal((await call(gerente, 'POST', `/api/users/${anaId}/block`, { blocked: true })).statusCode, 403);
    assert.equal((await call(gerente, 'DELETE', `/api/users/${anaId}`)).statusCode, 403);

    assert.equal((await call(admin, 'PATCH', `/api/users/${anaId}`, { role: 'gerente', name: 'Ana Souza' })).json().user.role, 'gerente');
    assert.equal((await call(tecnico, 'GET', '/api/users')).statusCode, 200, 'o perfil vale já na próxima requisição');
    assert.equal((await call(admin, 'PATCH', `/api/users/${anaId}`, { password: 'fraca' })).statusCode, 400);
    assert.equal((await call(admin, 'PATCH', `/api/users/${anaId}`, { password: 'Outra#Senha22' })).statusCode, 200);
    assert.equal((await call(tecnico, 'GET', '/api/catalog')).statusCode, 401, 'trocar a senha encerra as sessões');
    assert.equal((await login('ana', 'Senha#Forte1')).statusCode, 401);
    assert.equal((await login('ana', 'Outra#Senha22')).statusCode, 200);

    assert.equal((await call(admin, 'POST', `/api/users/${anaId}/block`, { blocked: true })).json().user.blocked, true);
    assert.equal((await login('ana', 'Outra#Senha22')).statusCode, 403);
    assert.equal((await call(admin, 'POST', `/api/users/${anaId}/block`, { blocked: false })).statusCode, 200);
    assert.equal((await login('ana', 'Outra#Senha22')).statusCode, 200);

    const cliente2 = await call(admin, 'GET', '/api/users');
    const biaId = cliente2.json().users.find((user: { username: string }) => user.username === 'bia').id as string;
    assert.equal((await call(admin, 'POST', `/api/users/${biaId}/block`, { blocked: true })).statusCode, 200);
    assert.equal((await call(cliente, 'GET', '/api/catalog')).statusCode, 401, 'bloquear derruba a sessão ativa');
    assert.equal((await call(admin, 'DELETE', `/api/users/${biaId}`)).statusCode, 200);
    assert.equal((await login('bia', 'Senha#Forte1')).statusCode, 401);

    assert.equal((await call(admin, 'POST', `/api/users/${me.id}/block`, { blocked: true })).statusCode, 400);
    assert.equal((await call(admin, 'DELETE', `/api/users/${me.id}`)).statusCode, 400);
    assert.equal((await call(admin, 'PATCH', `/api/users/${me.id}`, { role: 'gerente' })).statusCode, 400, 'último administrador');
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
