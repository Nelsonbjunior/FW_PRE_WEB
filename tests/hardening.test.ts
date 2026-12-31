import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync } from 'node:crypto';
import { Hub } from '../server/hub.ts';
import { createApp } from '../server/app.ts';

async function bootstrap() {
  const root = await mkdtemp(join(tmpdir(), 'fw-hard-'));
  await mkdir(join(root, '.secrets'));
  await writeFile(join(root, '.secrets', 'admin.json'), JSON.stringify({ username: 'admin', salt: 's', hash: scryptSync('test-password', 's', 64).toString('hex') }));
  return createApp(root, false);
}

test('CSP não usa mais style-src unsafe-inline', async () => {
  const { app } = await bootstrap();
  try {
    const csp = String((await app.inject({ url: '/api/health' })).headers['content-security-policy']);
    assert.match(csp, /style-src 'self'/);
    assert.doesNotMatch(csp, /style-src[^;]*unsafe-inline/);
    assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  } finally { await app.close(); }
});

test('security.txt público com Contact e Expires (RFC 9116)', async () => {
  const { app } = await bootstrap();
  try {
    const res = await app.inject({ url: '/.well-known/security.txt' });
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['content-type']), /text\/plain/);
    assert.match(res.body, /^Contact: /m);
    assert.match(res.body, /^Expires: \d{4}-\d{2}-\d{2}T/m);
  } finally { await app.close(); }
});

test('Hub só envia caminhos de pasta a gerentes; técnicos recebem só o sinal', () => {
  const hub = new Hub();
  const fake = () => { const writes: string[] = []; return { writes, on() {}, end() {}, write(t: string) { writes.push(t); } }; };
  const manager = fake(); const tech = fake();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  hub.add(manager as any, true);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  hub.add(tech as any, false);
  hub.publish({ reason: 'folder', imported: [{ productName: 'Triel', version: '2.0.1', path: 'TRIEL_2.0.1' }], problems: [{ path: 'X', message: 'conflito interno', status: 'conflict' }] });
  const managerData = manager.writes.join('');
  const techData = tech.writes.join('');
  assert.match(managerData, /TRIEL_2\.0\.1/);
  assert.match(managerData, /conflito interno/);
  assert.doesNotMatch(techData, /TRIEL_2\.0\.1/);
  assert.doesNotMatch(techData, /conflito interno/);
  assert.match(techData, /"reason":"folder"/); // ainda recebe o aviso de atualização
  hub.close();
});

test('Sinal sem dados sensíveis (reason api) chega igual a todos', () => {
  const hub = new Hub();
  const fake = () => { const writes: string[] = []; return { writes, on() {}, end() {}, write(t: string) { writes.push(t); } }; };
  const manager = fake(); const tech = fake();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  hub.add(manager as any, true);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  hub.add(tech as any, false);
  hub.publish({ reason: 'api' });
  assert.match(manager.writes.join(''), /"reason":"api"/);
  assert.match(tech.writes.join(''), /"reason":"api"/);
  hub.close();
});
