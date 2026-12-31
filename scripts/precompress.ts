import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

/** Gera .br e .gz ao lado de cada recurso de texto do dist. O servidor entrega o arquivo pronto (preCompressed). */
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const compressible = new Set(['.js', '.css', '.html', '.svg', '.json', '.map', '.txt']);
let files = 0, before = 0, after = 0;
const walk = (dir: string): void => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) { walk(path); continue; }
    if (!compressible.has(extname(name)) || name.endsWith('.br') || name.endsWith('.gz')) continue;
    const data = readFileSync(path);
    if (data.length < 512) continue;
    const brotli = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
    writeFileSync(`${path}.br`, brotli); writeFileSync(`${path}.gz`, gzipSync(data, { level: 9 }));
    files++; before += data.length; after += brotli.length;
  }
};
walk(dist);
console.log(`Pré-compressão: ${files} arquivos, ${(before / 1024).toFixed(0)} KB → ${(after / 1024).toFixed(0)} KB (brotli).`);
