import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, LoaderCircle, Trash2, X } from 'lucide-react';
import type { Release } from '../shared/types.ts';

export const platformCode = (platform: string) => ({ esp: 'ESP', avr: 'AVR', jlink: 'ARM' }[platform] ?? platform.slice(0, 3).toUpperCase());
export const platformName = (platform: string) => ({ esp: 'ESPRESSIF', avr: 'ARDUINO AVR', jlink: 'ARM / J-LINK' }[platform] ?? platform);
export const shortName = (name: string) => name.replace(/^\d+-/, '').replaceAll('_', ' ').replace(/\s*\([^)]*\)/g, '');
export const relativeDate = (date: string) => new Date(date).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'America/Manaus' });
export const dateTime = (date: string) => new Date(date).toLocaleString('pt-BR', { timeZone: 'America/Manaus', dateStyle: 'short', timeStyle: 'short' });
export const bytes = (size: number) => size >= 1048576 ? `${(size / 1048576).toFixed(1)} MB` : `${(size / 1024).toFixed(1)} KB`;
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível concluir a operação.';

export function timeAgo(date: string | null | undefined, now = Date.now()): string {
  if (!date) return '—';
  const seconds = Math.max(0, Math.round((now - new Date(date).getTime()) / 1000));
  if (seconds < 8) return 'agora mesmo';
  if (seconds < 60) return `há ${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  const days = Math.round(hours / 24);
  return days < 30 ? `há ${days} d` : relativeDate(date);
}

/** Atualiza o componente a cada `interval` ms para manter textos como "há 5 s" corretos. */
export function useNow(interval = 5000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), interval); return () => window.clearInterval(timer); }, [interval]);
  return now;
}

export type Tone = 'green' | 'amber' | 'red' | 'blue' | 'gray';
export function releaseStatus(release: Release): { label: string; tone: Tone } {
  if (release.status === 'withdrawn') return { label: 'Retirada', tone: 'red' };
  if (release.status === 'pending') return { label: 'Aguardando engenharia', tone: 'amber' };
  if (release.channel === 'stable') return { label: release.engineeringApproval ? 'Estável · validada' : 'Estável', tone: 'green' };
  return { label: 'Beta', tone: 'blue' };
}
export function StatusTag({ release }: { release: Release }) {
  const status = releaseStatus(release);
  return <span className={`tag ${status.tone}`}><i />{status.label}</span>;
}

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export function Modal({ title, subtitle, children, onClose, wide = false }: { title: string; subtitle: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); if (event.key === 'Tab') { const elements = ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input,select,textarea,[tabindex="0"]'); if (!elements?.length) return; const first = elements[0]; const last = elements[elements.length - 1]; if (event.shiftKey && document.activeElement === first) { last.focus(); event.preventDefault(); } else if (!event.shiftKey && document.activeElement === last) { first.focus(); event.preventDefault(); } } }; document.addEventListener('keydown', keydown); ref.current?.querySelector<HTMLElement>('button')?.focus(); const previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { document.removeEventListener('keydown', keydown); document.body.style.overflow = previousOverflow; previous?.focus(); }; }, []);
  return <div className="modal-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><div ref={ref} className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><div><h2 id="modal-title">{title}</h2><p>{subtitle}</p></div><button className="icon-button" aria-label="Fechar janela" onClick={onClose}><X size={21} /></button></div>{children}</div></div>;
}

/** Confirmação de ação destrutiva. `confirmText` exige digitar o texto para liberar o botão. */
export function ConfirmModal({ title, subtitle, children, confirmLabel, confirmText, icon, onConfirm, onClose }:
  { title: string; subtitle: string; children: React.ReactNode; confirmLabel: string; confirmText?: string; icon?: React.ReactNode; onConfirm: () => Promise<void>; onClose: () => void }) {
  const [typed, setTyped] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const ready = !confirmText || typed.trim().toLowerCase() === confirmText.toLowerCase();
  return <Modal title={title} subtitle={subtitle} onClose={() => { if (!busy) onClose(); }}>
    <div className="confirm-body">
      <div className="danger-note"><AlertTriangle size={18} /><div>{children}</div></div>
      {confirmText && <label className="confirm-field"><span>Digite <strong>{confirmText}</strong> para confirmar</span><input value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" disabled={busy} /></label>}
      {error && <div role="alert" className="error-box">{error}</div>}
      <div className="modal-actions">
        <button className="btn secondary" disabled={busy} onClick={onClose}>Cancelar</button>
        <button className="btn danger" disabled={busy || !ready} onClick={async () => { setBusy(true); setError(''); try { await onConfirm(); } catch (e) { setError(errorMessage(e)); setBusy(false); } }}>
          {busy ? <LoaderCircle className="spin" size={17} /> : (icon ?? <Trash2 size={16} />)} {confirmLabel}
        </button>
      </div>
    </div>
  </Modal>;
}
