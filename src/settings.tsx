import { useEffect, useRef, useState } from 'react';
import { FolderOpen, ImagePlus, LoaderCircle, RotateCcw, Check } from 'lucide-react';
import type { FolderState } from '../shared/types.ts';
import { api } from './api.ts';
import { brandUrl, bumpBrand, useBrandVersion } from './brand.ts';
import { Modal, errorMessage } from './ui.tsx';

type Settings = { folder: { dir: string; defaultDir: string; custom: boolean }; brand: { logo: { custom: boolean }; icon: { custom: boolean } } };

function BrandCard({ kind, title, hint, custom, onChanged, notify, onError }: { kind: 'logo' | 'icon'; title: string; hint: string; custom: boolean; onChanged: () => void; notify: (text: string) => void; onError: (text: string) => void }) {
  const version = useBrandVersion(); const input = useRef<HTMLInputElement>(null); const [busy, setBusy] = useState(false);
  const send = async (file: File | undefined) => {
    if (!file) return; setBusy(true);
    try { const data = new FormData(); data.append('file', file, file.name); await api(`/admin/brand/${kind}`, { method: 'POST', body: data }); bumpBrand(); onChanged(); notify(kind === 'logo' ? 'Logo atualizada.' : 'Ícone atualizado. A aba do navegador pode demorar a refletir.'); }
    catch (e) { onError(errorMessage(e)); } finally { setBusy(false); if (input.current) input.current.value = ''; }
  };
  const restore = async () => {
    setBusy(true);
    try { await api(`/admin/brand/${kind}`, { method: 'DELETE' }); bumpBrand(); onChanged(); notify('Imagem padrão restaurada.'); } catch (e) { onError(errorMessage(e)); } finally { setBusy(false); }
  };
  return <article className="brand-card">
    <header><h3>{title}</h3><span className={`tag ${custom ? 'blue' : ''}`}><i />{custom ? 'Personalizada' : 'Padrão Premium'}</span></header>
    <div className={`brand-preview ${kind}`}>
      <span className="on-light"><img src={brandUrl(kind, version)} alt={`${title} sobre fundo claro`} /></span>
      <span className="on-dark"><img src={brandUrl(kind, version)} alt={`${title} sobre fundo escuro`} /></span>
    </div>
    <p className="hint-text">{hint}</p>
    <div className="actions">
      <button className="btn secondary small" disabled={busy} onClick={() => input.current?.click()}>{busy ? <LoaderCircle className="spin" size={14} /> : <ImagePlus size={14} />} Trocar imagem</button>
      {custom && <button className="btn secondary small" disabled={busy} onClick={restore}><RotateCcw size={14} /> Restaurar padrão</button>}
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden aria-label={`Selecionar ${title.toLowerCase()}`} onChange={event => { void send(event.target.files?.[0]); }} />
    </div>
  </article>;
}

export function SettingsPanel({ onFolderChanged, notify, onError }: { onFolderChanged: (state: FolderState) => void; notify: (text: string) => void; onError: (text: string) => void }) {
  const [settings, setSettings] = useState<Settings | null>(null); const [dir, setDir] = useState(''); const [create, setCreate] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [confirming, setConfirming] = useState<{ dir: string | null } | null>(null);
  const load = () => api<Settings>('/admin/settings').then(result => { setSettings(result); setDir(current => current || result.folder.dir); }).catch(e => onError(errorMessage(e)));
  useEffect(() => { void load(); }, []);
  const current = settings?.folder.dir ?? '';
  const changed = !!settings && dir.trim().replace(/^["']+|["']+$/g, '').toLowerCase() !== current.toLowerCase();
  const apply = async (target: string | null) => {
    setBusy(true); setError('');
    try {
      const state = await api<FolderState>('/admin/settings/folder', { method: 'POST', body: JSON.stringify({ dir: target, create }) });
      onFolderChanged(state); setDir(state.dir); setConfirming(null); await load();
      notify(target === null ? 'Pasta padrão restaurada e monitorada.' : `Pasta alterada. ${state.packages} pacote(s) encontrado(s) em ${state.dir}.`);
    } catch (e) { setError(errorMessage(e)); setConfirming(null); } finally { setBusy(false); }
  };
  return <div className="settings">
    <section className="block">
      <header><h2>Identidade visual</h2></header>
      <div className="brand-cards">
        <BrandCard kind="logo" title="Logo" hint="Aparece no menu lateral e na tela de entrada. Logo horizontal, PNG, JPEG ou WebP de até 2 MB; fundo transparente funciona melhor." custom={settings?.brand.logo.custom ?? false} onChanged={load} notify={notify} onError={onError} />
        <BrandCard kind="icon" title="Ícone" hint="Imagem quadrada usada na aba do navegador e no menu recolhido. PNG, JPEG ou WebP de até 2 MB, de preferência 256 × 256." custom={settings?.brand.icon.custom ?? false} onChanged={load} notify={notify} onError={onError} />
      </div>
    </section>
    <section className="block">
      <header><h2>Pasta de firmwares</h2>{settings && <span className={`tag ${settings.folder.custom ? 'blue' : ''}`}><i />{settings.folder.custom ? 'Personalizada' : 'Padrão'}</span>}</header>
      <form className="folder-form" onSubmit={event => { event.preventDefault(); if (changed && dir.trim()) setConfirming({ dir: dir.trim() }); }}>
        <label>Caminho completo da pasta monitorada
          <span className="path-field"><FolderOpen size={17} /><input className="mono" value={dir} onChange={event => setDir(event.target.value)} spellCheck={false} placeholder="D:\PREMIUM\Ploader\Firmwares" disabled={busy || !settings} /></span></label>
        <label className="check"><input type="checkbox" checked={create} onChange={event => setCreate(event.target.checked)} disabled={busy} /> Criar a pasta se não existir</label>
        {error && <div role="alert" className="error-box">{error}</div>}
        <div className="actions">
          <button className="btn primary" disabled={busy || !changed || !dir.trim()}>{busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />} Aplicar pasta</button>
          {settings?.folder.custom && <button type="button" className="btn secondary" disabled={busy} onClick={() => setConfirming({ dir: null })}><RotateCcw size={15} /> Restaurar padrão</button>}
          {changed && <button type="button" className="btn secondary" disabled={busy} onClick={() => { setDir(current); setError(''); }}>Descartar</button>}
        </div>
        <div className="note"><FolderOpen size={17} /><p>A troca vale na hora, sem reiniciar o servidor, e fica salva para os próximos inícios. Os pacotes da nova pasta entram na fila de engenharia. As versões já cadastradas continuam no catálogo e <strong>nenhum arquivo é movido ou apagado</strong> na pasta anterior. Padrão: <span className="mono">{settings?.folder.defaultDir ?? '…'}</span></p></div>
      </form>
    </section>
    {confirming && <Modal title="Alterar a pasta de firmwares" subtitle="O monitoramento muda imediatamente." onClose={() => { if (!busy) setConfirming(null); }}>
      <div className="confirm-body">
        <dl className="swap"><dt>De</dt><dd className="mono">{current}</dd><dt>Para</dt><dd className="mono">{confirming.dir ?? settings?.folder.defaultDir}</dd></dl>
        <div className="note"><FolderOpen size={17} /><p>A plataforma passa a ler e a gravar pacotes publicados na nova pasta. Os pacotes encontrados nela são importados como pendentes de aprovação. Se um deles repetir uma versão já existente, aparece como conflito.</p></div>
        <div className="modal-actions"><button className="btn secondary" disabled={busy} onClick={() => setConfirming(null)}>Cancelar</button>
          <button className="btn primary" disabled={busy} onClick={() => void apply(confirming.dir)}>{busy ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />} Alterar pasta</button></div>
      </div>
    </Modal>}
  </div>;
}
