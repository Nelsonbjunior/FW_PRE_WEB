/**
 * Define variáveis CSS num elemento via CSSOM (ref callback).
 * A API `element.style.setProperty` não é governada pela CSP `style-src`,
 * ao contrário do atributo `style="..."` do HTML. Permite valores dinâmicos
 * (largura de progresso, tempos de animação) sem exigir `'unsafe-inline'`.
 */
export const cssVars = (vars: Record<string, string | number>) => (el: SVGElement | HTMLElement | null): void => {
  if (!el) return;
  for (const [key, value] of Object.entries(vars)) el.style.setProperty(key, String(value));
};
