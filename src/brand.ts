import { useEffect, useState, useSyncExternalStore } from 'react';

/** Versão das imagens de marca: muda quando o administrador troca a logo ou o ícone, para o navegador recarregar. */
let version = Date.now();
const subscribers = new Set<() => void>();
export const brandUrl = (kind: 'logo' | 'icon', v = version) => `/brand/${kind}?v=${v}`;
export function bumpBrand(): void {
  version = Date.now();
  document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]').forEach(link => { link.href = brandUrl('icon'); });
  subscribers.forEach(notify => notify());
}
export const useBrandVersion = (): number => useSyncExternalStore(callback => { subscribers.add(callback); return () => { subscribers.delete(callback); }; }, () => version);

const darkCache = new Map<string, string>();
/** Versão da logo para fundo escuro: cinzas (texto) viram claros, a marca colorida é preservada e o fundo branco de JPEG some. */
export function useDarkLogo(): string {
  const src = brandUrl('logo', useBrandVersion());
  const [url, setUrl] = useState(() => darkCache.get(src) ?? src);
  useEffect(() => {
    const cached = darkCache.get(src);
    if (cached) { setUrl(cached); return; }
    setUrl(src);
    let alive = true;
    const image = new Image();
    image.onload = () => {
      try {
        const scale = Math.min(1, 900 / image.naturalWidth);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d'); if (!context) return;
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const frame = context.getImageData(0, 0, canvas.width, canvas.height); const d = frame.data;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] === 0) continue;
          const r = d[i], g = d[i + 1], b = d[i + 2]; const sat = Math.max(r, g, b) - Math.min(r, g, b); const lum = (r + g + b) / 3;
          if (sat < 26 && lum > 232) { d[i + 3] = 0; continue; }
          if (sat < 48) { const out = Math.max(150, Math.min(245, 245 - (lum - 90) * 0.9)); d[i] = out - 6; d[i + 1] = out; d[i + 2] = out - 3; }
        }
        context.putImageData(frame, 0, 0);
        const result = canvas.toDataURL('image/png'); darkCache.set(src, result);
        if (alive) setUrl(result);
      } catch { /* mantém a imagem original */ }
    };
    image.src = src;
    return () => { alive = false; };
  }, [src]);
  return url;
}
