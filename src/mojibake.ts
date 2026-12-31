/** Caracteres do Windows-1252 nas posições 0x80–0x9F (ordem do byte). */
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
/** Início típico de uma sequência UTF-8 lida como Windows-1252 (Ã, Â, â…) seguido de um byte de continuação. */
const SUSPECT = /[Â-ô][\u0080-¿ŒœŠšŸŽžƒˆ˜–-›€™]/;

/**
 * Pontes antigas devolvem UTF-8 lido como Windows-1252 ("versÃ£o", "â€”").
 * Reverte para o texto correto; se o resultado não for UTF-8 válido, mantém o original.
 */
export function fixMojibake(text: string): string {
  if (!SUSPECT.test(text)) return text;
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0)!; const index = CP1252.indexOf(char);
    if (code < 0x100) bytes.push(code); else if (index >= 0) bytes.push(0x80 + index); else return text;
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)); } catch { return text; }
}
