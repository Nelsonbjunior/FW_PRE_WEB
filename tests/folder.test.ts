import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scryptSync } from 'node:crypto';
import { createApp } from '../server/app.ts';
import { addRelease, sha256 } from '../server/repository.ts';

const espBinary = (version: string) => {
  const bytes = Buffer.alloc(512); bytes[0] = 0xe9; bytes.writeUInt16LE(9, 12); bytes.writeUInt32LE(0xabcd5432, 32); bytes.write(version, 48); bytes.write('test', 80); bytes.fill(0x34, 176, 208);
  return bytes;
};
const manifestFor = (name: string, version: string, bytes: Buffer) => ({ name, version, platform: 'esp', esp: { chip: 'esp32s3' }, files: [{ file: 'app.bin', offset: '0x10000', sha256: sha256(bytes) }] });
const dropPackage = async (dir: string, bytes: Buffer, manifest: object) => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'app.bin'), bytes); await writeFile(join(dir, 'ploader.json'), JSON.stringify(manifest));
  const old = new Date(Date.now() - 60_000);
  for (const name of ['app.bin', 'ploader.json']) await utimes(join(dir, name), old, old); // cópia "terminada"
};

test('pasta FIRMWARE: publicar grava o pacote, detecta pastas novas, bloqueia versões repetidas e exclui para a lixeira', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fw-folder-'));
  await mkdir(join(root, '.secrets'));
  await writeFile(join(root, '.secrets', 'admin.json'), JSON.stringify({ username: 'admin', salt: 'salt', hash: scryptSync('test-password', 'salt', 64).toString('hex') }));
  const { app, store, folder, hub } = await createApp(root, false);
  const events: { reason: string; imported?: { version: string }[] }[] = [];
  const fake = { on() {}, write(text: string) { const match = /^event: catalog\ndata: (.*)\n\n$/s.exec(text); if (match) events.push(JSON.parse(match[1])); return true; }, end() {} };
  hub.add(fake as never, true); // tela do administrador: recebe os avisos completos de pasta
  try {
    const headers = { 'x-fw-request': '1', origin: 'http://127.0.0.1:8791' };
    const login = await app.inject({ method: 'POST', url: '/api/login', headers, payload: { username: 'admin', password: 'test-password' } });
    const cookie = String(login.headers['set-cookie']).split(';')[0];
    const publish = async (productName: string, version: string, bytes: Buffer) => {
      const form = new FormData();
      form.set('metadata', JSON.stringify({ productId: 'produto-folder', productName, channel: 'beta', hardware: 'rev-a' }));
      form.set('manifest', JSON.stringify(manifestFor(productName, version, bytes)));
      form.set('file', new Blob([Uint8Array.from(bytes).buffer]), 'app.bin');
      const request = new Request('http://localhost/x', { method: 'POST', body: form });
      return app.inject({ method: 'POST', url: '/api/admin/releases', headers: { ...headers, cookie, 'content-type': request.headers.get('content-type')! }, payload: Buffer.from(await request.arrayBuffer()) });
    };

    // 1. Publicar salva em FIRMWARE
    const first = await publish('Produto Folder', '1.0.0', espBinary('1.0.0'));
    assert.equal(first.statusCode, 201, first.body);
    const release = first.json().release as { id: string; folder: string };
    assert.equal(release.folder, 'PRODUTO-FOLDER_1.0.0_HW-rev-a');
    const saved = join(root, 'FIRMWARE', ...release.folder.split('/'));
    assert.deepEqual((await readdir(saved)).sort(), ['app.bin', 'ploader.json', 'premium.json']);
    assert.equal(JSON.parse(await readFile(join(saved, 'premium.json'), 'utf8')).productId, 'produto-folder');
    assert.ok(events.some(event => event.reason === 'api'), 'a tela recebe aviso em tempo real após publicar');

    // 2. A mesma versão não entra duas vezes
    const again = await publish('Produto Folder', '1.0.0', espBinary('1.0.0'));
    assert.equal(again.statusCode, 400); assert.match(again.json().error, /FIRMWARE/);
    await folder.scan();
    assert.equal(folder.state().entries.find(entry => entry.path === release.folder)?.status, 'synced');
    assert.equal(store.releases().length, 1);

    // 3. Pasta copiada à mão é detectada e vai para a fila de engenharia
    const manual = espBinary('1.1.0');
    await dropPackage(join(root, 'FIRMWARE', 'Produto Folder Manual'), manual, manifestFor('Produto Novo', '1.1.0', manual));
    await folder.scan();
    const imported = store.releases().find(item => item.version === '1.1.0');
    assert.ok(imported, 'pacote novo aparece no catálogo sem reiniciar');
    assert.equal(imported.status, 'pending'); assert.equal(imported.folder, 'Produto Folder Manual');
    assert.ok(events.some(event => event.imported?.some(item => item.version === '1.1.0')), 'aviso em tempo real do pacote importado');

    // 4. Versão repetida na pasta: conteúdo diferente e cópia idêntica viram conflito, sem duplicar o catálogo
    const different = espBinary('1.1.0'); different.fill(0x55, 300, 320);
    await dropPackage(join(root, 'FIRMWARE', 'outra'), different, manifestFor('Produto Novo', '1.1.0', different));
    await dropPackage(join(root, 'FIRMWARE', 'copia'), manual, manifestFor('Produto Novo', '1.1.0', manual));
    await folder.scan();
    const conflicts = folder.state().entries.filter(entry => entry.status === 'conflict');
    assert.equal(conflicts.length, 2, JSON.stringify(folder.state().entries));
    assert.equal(store.releases().filter(item => item.version === '1.1.0').length, 1);
    assert.equal(folder.state().entries.find(entry => entry.path === 'Produto Folder Manual')?.status, 'synced');
    assert.ok(store.events().some(event => event.action === 'folder.conflict'));

    // 5. Pacote incompleto fica inválido sem quebrar a varredura
    await mkdir(join(root, 'FIRMWARE', 'quebrado'));
    await writeFile(join(root, 'FIRMWARE', 'quebrado', 'ploader.json'), JSON.stringify(manifestFor('Quebrado', '2.0.0', espBinary('2.0.0'))));
    await utimes(join(root, 'FIRMWARE', 'quebrado', 'ploader.json'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    await folder.scan();
    assert.match(folder.state().entries.find(entry => entry.path === 'quebrado')!.message, /app\.bin/);

    // 6. Excluir (admin): sai do catálogo, vai para .lixeira e libera a versão
    const del = await app.inject({ method: 'DELETE', url: `/api/admin/releases/${release.id}`, headers: { ...headers, cookie } });
    assert.equal(del.statusCode, 200, del.body);
    assert.equal(store.get(release.id), undefined);
    assert.equal(existsSync(saved), false);
    const trashed = await readdir(join(root, '.lixeira'));
    assert.equal(trashed.length, 1); assert.ok(existsSync(join(root, '.lixeira', trashed[0], 'pacote', 'ploader.json')));
    assert.equal((await publish('Produto Folder', '1.0.0', espBinary('1.0.0'))).statusCode, 201);
    assert.equal((await app.inject({ method: 'DELETE', url: '/api/admin/releases/inexistente', headers: { ...headers, cookie } })).statusCode, 404);
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/admin/releases/${release.id}`, headers })).statusCode, 401);

    // 7. Catálogo antigo (sem pasta) é exportado para FIRMWARE
    const legacyBytes = espBinary('3.0.0');
    const legacy = await addRelease(root, store, { productId: 'legado', productName: 'Legado', hardware: 'padrao', channel: 'stable' }, manifestFor('Legado', '3.0.0', legacyBytes), new Map([['app.bin', legacyBytes]]));
    assert.equal(legacy.folder, undefined);
    assert.ok(await folder.exportMissing() >= 1);
    assert.equal(store.get(legacy.id)?.folder, 'LEGADO_3.0.0');
    await folder.scan();
    assert.equal(folder.state().entries.find(entry => entry.path === 'LEGADO_3.0.0')?.status, 'synced');
    assert.equal(store.releases().filter(item => item.productId === 'legado').length, 1);

    // 8. Rotas administrativas exigem sessão
    for (const url of ['/api/admin/folder']) assert.equal((await app.inject({ method: 'GET', url })).statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url: '/api/admin/folder', headers: { cookie } })).json().entries.length >= 4, true);
  } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
});
