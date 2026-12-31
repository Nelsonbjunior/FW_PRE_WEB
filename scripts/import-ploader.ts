import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../server/store.ts';
import { addRelease, slugify } from '../server/repository.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = process.argv[2] ?? 'D:\\PREMIUM\\Ploader\\Firmwares';
const store = new Store(root);
try {
  for (const folder of await readdir(source, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue;
    const location = join(source, folder.name);
    let text: string;
    try { text = await readFile(join(location, 'ploader.json'), 'utf8'); } catch { continue; }
    const manifest = JSON.parse(text) as { name: string; version: string; files: { file: string }[] };
    const productId = slugify(folder.name);
    if (store.releases().some(item => item.productId === productId && item.version === manifest.version)) { console.log('Preservado: ' + folder.name + ' ' + manifest.version); continue; }
    const files = new Map<string, Uint8Array>();
    for (const file of manifest.files) files.set(file.file, await readFile(join(location, file.file)));
    const release = await addRelease(root, store, { productId, productName: manifest.name, hardware: 'padrao', channel: 'stable', notes: 'Pacote existente importado do Ploader.' }, manifest, files);
    console.log(`${release.productName} • catálogo ${release.version} • build ${release.embedded?.version ?? 'não disponível'} • ${release.embedded ? 'identificação ESP disponível' : 'gravação externa'}`);
  }
} finally { store.close(); }
