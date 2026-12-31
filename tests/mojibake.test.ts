import test from 'node:test';
import assert from 'node:assert/strict';
import { fixMojibake } from '../src/mojibake.ts';

const broken = (text: string) => new TextDecoder('windows-1252').decode(Buffer.from(text, 'utf8'));

test('texto UTF-8 lido como Windows-1252 é restaurado; texto correto não muda', () => {
  const original = 'Ploader 1.0.3 — 10/11/2026 versão 0.4.5 FALHA NA GRAVAÇÃO (código 1) ✖ alimentação';
  assert.equal(fixMojibake(broken(original)), original);
  assert.equal(fixMojibake('Gravação concluída — versão 0.4.5'), 'Gravação concluída — versão 0.4.5');
  assert.equal(fixMojibake('apenas ASCII'), 'apenas ASCII');
  assert.equal(fixMojibake('Ã solto'), 'Ã solto');
});
