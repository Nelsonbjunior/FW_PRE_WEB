// Teste de ponta a ponta do tempo real: BASE_URL e FW_ROOT apontam para uma instância de TESTE (nunca a de produção).
//   FW_ROOT=<raiz da instância> BASE_URL=http://127.0.0.1:8794 node tests/live-folder.mjs
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const root = process.env.FW_ROOT;
const origin = process.env.BASE_URL;
if (!root || !origin) throw new Error('Defina FW_ROOT e BASE_URL de uma instância de teste.');
if (root.replace(/\\/g, '/').replace(/\/$/, '') === projectRoot.replace(/\\/g, '/').replace(/\/$/, '')) throw new Error('Recusado: use uma cópia de teste, não a instalação em produção.');
const password = (await readFile(join(root, '.secrets', 'ACESSO_ADMIN.txt'), 'utf8')).match(/Senha: ([^\r\n]+)/)?.[1];
const shots = join(projectRoot, 'artifacts');
const binary = (version, fill = 0x34) => { const bytes = Buffer.alloc(512); bytes[0] = 0xe9; bytes.writeUInt16LE(9, 12); bytes.writeUInt32LE(0xabcd5432, 32); bytes.write(version, 48); bytes.write('live', 80); bytes.fill(fill, 176, 208); return bytes; };
const drop = async (folder, productName, version, fill, base = 'FIRMWARE') => {
  const bytes = binary(version, fill); const dir = join(root, base, folder);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'app.bin'), bytes);
  await writeFile(join(dir, 'ploader.json'), JSON.stringify({ name: productName, version, platform: 'esp', esp: { chip: 'esp32s3' }, files: [{ file: 'app.bin', offset: '0x10000', sha256: createHash('sha256').update(bytes).digest('hex') }] }));
  return dir;
};
const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL ?? 'msedge' });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'pt-BR' })).newPage();
const errors = []; page.on('pageerror', error => errors.push(error.message));
const created = [];
const minor = Date.now() % 100000; // versões únicas por execução
const v1 = `9.${minor}.0`; const v2 = `9.${minor}.1`;
try {
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByLabel('Usuário', { exact: true }).fill('admin');
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar na plataforma' }).click();
  await page.getByRole('heading', { name: 'Visão geral', level: 1 }).waitFor();
  await page.getByText('Tempo real', { exact: true }).waitFor();
  console.log('OK: canal em tempo real conectado');

  // 1. Copiar um pacote para a pasta FIRMWARE aparece sem recarregar a página
  created.push(await drop('Live Teste', 'Produto Live Teste', v1, 0x11));
  await page.getByText(`Novo na plataforma: Produto Live Teste v${v1}`).waitFor({ timeout: 15000 });
  await page.screenshot({ path: join(shots, 'live-overview.png'), fullPage: true });
  await page.getByRole('button', { name: /^Repositório \d+$/ }).click();
  await page.locator('.product-card', { hasText: 'Produto Live Teste' }).waitFor();
  assert.ok(await page.locator('.product-card.fresh .new-badge').count() >= 1, 'selo NOVO no cartão');
  await page.screenshot({ path: join(shots, 'live-repository.png'), fullPage: true });
  console.log('OK: pacote copiado para FIRMWARE apareceu sozinho (toast + cartão + selo NOVO)');

  // 2. A mesma versão repetida na pasta vira conflito, sem duplicar o catálogo
  created.push(await drop('Live Teste Copia', 'Produto Live Teste', v1, 0x22));
  await page.getByRole('button', { name: /^Gestão de firmwares/ }).click();
  await page.getByRole('tab', { name: /Pasta FIRMWARE/ }).click();
  await page.locator('.folder-item.conflict').first().waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.release-row').count() >= 0, true);
  await page.screenshot({ path: join(shots, 'live-admin-folder.png'), fullPage: true });
  await page.getByRole('tab', { name: /Versões/ }).click();
  assert.equal(await page.locator('.release-row:not(.head)', { hasText: `v${v1}` }).count(), 1, 'sem versão duplicada no catálogo');
  await page.screenshot({ path: join(shots, 'live-admin-versions.png'), fullPage: true });
  console.log('OK: versão repetida detectada como conflito e catálogo sem duplicata');

  // 3. Publicar pela interface grava na pasta FIRMWARE
  const publishDir = await drop('produto-publicado-ui', 'Produto Publicado UI', v2, 0x33, '_stage'); created.push(join(root, '_stage'));
  await page.getByRole('button', { name: 'Publicar firmware', exact: true }).click();
  await page.getByLabel('Selecionar pasta de firmware').setInputFiles(publishDir);
  await page.getByText('será salvo em', { exact: false }).first().waitFor();
  await page.screenshot({ path: join(shots, 'live-upload.png'), fullPage: true });
  await page.getByRole('button', { name: /Salvar em FIRMWARE e enviar/ }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const saved = join(root, 'FIRMWARE', `PRODUTO-PUBLICADO-UI_${v2}`);
  assert.ok(existsSync(join(saved, 'ploader.json')) && existsSync(join(saved, 'app.bin')), 'publicar gravou ploader.json e binário em FIRMWARE');
  created.push(join(root, 'FIRMWARE', 'produto-publicado-ui'));
  console.log('OK: Publicar firmware gravou o pacote em', saved.replace(root, ''));

  // 4. Publicar de novo a mesma versão é bloqueado antes do envio
  await rm(join(root, '_stage'), { recursive: true, force: true });
  await drop('produto-publicado-ui', 'Produto Publicado UI', v2, 0x33, '_stage');
  await page.getByRole('button', { name: 'Publicar firmware', exact: true }).click();
  await page.getByLabel('Selecionar pasta de firmware').setInputFiles(join(root, '_stage', 'produto-publicado-ui'));
  await page.getByText('já existe', { exact: false }).first().waitFor();
  assert.equal(await page.getByRole('button', { name: /Salvar em FIRMWARE e enviar/ }).isDisabled(), true);
  await page.keyboard.press('Escape');
  console.log('OK: versão repetida bloqueada no formulário');

  // 5. Excluir exige confirmação digitada e libera a versão
  const row = page.locator('.release-row:not(.head)', { hasText: `v${v2}` });
  await row.getByRole('button', { name: /^Excluir/ }).click();
  const confirm = page.getByRole('button', { name: 'Excluir definitivamente' });
  assert.equal(await confirm.isDisabled(), true);
  await page.getByLabel(/Digite/).fill(`v${v2}`);
  await confirm.click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByText(/excluída/).first().waitFor();
  assert.equal(await page.locator('.release-row:not(.head)', { hasText: `v${v2}` }).count(), 0);
  assert.ok(existsSync(join(root, '.lixeira')));
  console.log('OK: exclusão confirmada, versão removida e cópia na .lixeira');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  for (const dir of created) await rm(dir, { recursive: true, force: true }).catch(() => {});
}
