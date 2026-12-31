import { mkdir, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../server/store.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = join(root, 'backups', new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(destination, { recursive: true });
const store = new Store(root);
try {
  const dbPath = join(destination, 'firmware.sqlite').replace(/'/g, "''");
  store.db.exec(`VACUUM INTO '${dbPath}'`);
  await cp(join(root, 'repository'), join(destination, 'repository'), { recursive: true });
  await mkdir(join(root, 'staging'), { recursive: true });
  await cp(join(root, 'staging'), join(destination, 'staging'), { recursive: true });
  await cp(join(root, '.secrets'), join(destination, '.secrets'), { recursive: true });
  console.log('Backup privado criado em: ' + destination);
} finally { store.close(); }
