import { randomBytes, scryptSync } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../server/store.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
await mkdir(join(root, '.secrets'), { recursive: true });
const location = join(root, '.secrets', 'admin.json');
let exists = false;
try { await readFile(location); exists = true; } catch { /* primeira instalação */ }
if (!exists || process.argv.includes('--rotate')) {
  const username = 'admin';
  const password = randomBytes(21).toString('base64url');
  const salt = randomBytes(16).toString('hex');
  await writeFile(location, JSON.stringify({ username, salt, hash: scryptSync(password, salt, 64).toString('hex') }), { mode: 0o600 });
  await writeFile(join(root, '.secrets', 'ACESSO_ADMIN.txt'), `Premium Firmware\nURL: https://firmware.appdevtest.shop\nUsuário: ${username}\nSenha: ${password}\n\nArquivo privado: não publicar ou compartilhar em repositórios.\n`, { mode: 0o600 });
  if (exists) {
    const store = new Store(root);
    store.db.exec('DELETE FROM sessions');
    const stored = JSON.parse(await readFile(location, 'utf8')) as { username: string; salt: string; hash: string };
    try { store.db.prepare('UPDATE users SET salt=?,hash=? WHERE username=?').run(stored.salt, stored.hash, stored.username); } catch { /* tabela de usuários ainda não existe */ }
    store.close();
  }
  console.log('Administrador configurado. Credenciais em .secrets/ACESSO_ADMIN.txt (não exibidas no terminal).');
} else console.log('Administrador existente preservado.');
