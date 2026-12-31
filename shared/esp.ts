import type { EspDescriptor } from './types.ts';

const text = (bytes: Uint8Array, offset: number, length: number) => new TextDecoder().decode(bytes.subarray(offset, offset + length)).split('\0')[0].trim();
export const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
export const normalizeChip = (chip: string) => chip.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/\(.*/, '');

export function readEspDescriptor(bytes: Uint8Array): EspDescriptor | null {
  if (bytes.length < 288 || bytes[0] !== 0xe9) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(32, true) !== 0xabcd5432) return null;
  const hash = hex(bytes.subarray(176, 208));
  if (/^0+$/.test(hash) || /^f+$/.test(hash)) return null;
  return { version: text(bytes, 48, 32), project: text(bytes, 80, 32),
    date: `${text(bytes, 128, 16)} ${text(bytes, 112, 16)}`.trim(),
    idf: text(bytes, 144, 32), elfSha256: hash, chipId: view.getUint16(12, true) };
}

export type AppPartition = { address: number; size: number; label: string; subtype: number };
export function readPartitionTable(bytes: Uint8Array): AppPartition[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const partitions: AppPartition[] = [];
  for (let offset = 0; offset + 32 <= bytes.length; offset += 32) {
    const magic = view.getUint16(offset, true);
    if (magic === 0xffff || magic === 0xebeb) break;
    if (magic !== 0x50aa) throw new Error('Tabela de partições inválida; leitura interrompida.');
    if (bytes[offset + 2] !== 0) continue;
    const address = view.getUint32(offset + 4, true);
    const size = view.getUint32(offset + 8, true);
    if (address < 0x1000 || size < 288 || address + size > 0x1000000) throw new Error('Partição fora dos limites suportados.');
    partitions.push({ address, size, label: text(bytes, offset + 12, 16), subtype: bytes[offset + 3] });
  }
  return partitions;
}

export function compatibleChip(detected: string, expected: string): boolean {
  return normalizeChip(detected) === normalizeChip(expected);
}

export function validateUpdateLayout(currentTable: Uint8Array, files: { data: Uint8Array; address: number }[], appAddress: number, appSize: number): void {
  const apps = readPartitionTable(currentTable);
  if (apps.length !== 1 || apps[0].address !== appAddress || appSize > apps[0].size) throw new Error('A aplicação não cabe na partição atual ou exige outro layout. Use o fluxo de bancada.');
  const newTable = files.find(file => file.address === 0x8000);
  if (newTable && (newTable.data.length > currentTable.length || !newTable.data.every((value, index) => value === currentTable[index]))) {
    throw new Error('A atualização altera a tabela de partições. Faça a migração pelo fluxo de bancada para preservar os dados do equipamento.');
  }
}
