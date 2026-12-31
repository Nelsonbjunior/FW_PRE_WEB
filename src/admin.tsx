import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpRight, CheckCircle2, Clock3, Copy, FileCode2, FolderOpen, FolderSync, History, LoaderCircle, RefreshCw, Search, Settings2, ShieldCheck, Trash2, Undo2, Upload, Users, XCircle } from 'lucide-react';
import type { AuditEvent, FolderPackage, FolderState, Product, Release } from '../shared/types.ts';
import { UsersPanel } from './users.tsx';
import { SettingsPanel } from './settings.tsx';
import type { Me } from './shell.tsx';
import { api } from './api.ts';
import { Modal, StatusTag, bytes, copyText, errorMessage, platformName, shortName, timeAgo, useNow } from './ui.tsx';

export type AdminTab = 'versions' | 'folder' | 'activity' | 'users' | 'settings';
type StatusFilter = 'all' | 'pending' | 'stable' | 'beta' | 'withdrawn';
const filters: [StatusFilter, string][] = [['all', 'Todas'], ['pending', 'Em análise'], ['stable', 'Estáveis'], ['beta', 'Beta'], ['withdrawn', 'Retiradas']];
const folderLabels: Record<FolderPackage['status'], { label: string; tone: string }> = {
  synced: { label: 'Sincronizado', tone: 'green' }, imported: { label: 'Novo · importado', tone: 'blue' }, waiting: { label: 'Copiando…', tone: 'amber' },
  conflict: { label: 'Versão repetida', tone: 'red' }, invalid: { label: 'Pacote inválido', tone: 'red' },
};
const matches = (release: Release, filter: StatusFilter) => filter === 'all' || (filter === 'pending' && release.status !== 'withdrawn' && !release.engineeringApproval) ||
  (filter === 'stable' && release.status === 'published' && release.channel === 'stable') || (filter === 'beta' && release.status === 'published' && release.channel === 'beta') ||
  (filter === 'withdrawn' && release.status === 'withdrawn');

const actionLabels: Record<string, string> = { 'release.staged': 'Pacote aguardando engenharia', 'release.imported': 'Firmware publicado', 'release.engineering.approved': 'Validação de engenharia registrada', 'critical.target.selected': 'Destino de gravação selecionado', 'critical.recovery.selected': 'Recuperação do horímetro selecionada', 'release.channel': 'Canal atualizado', 'release.withdrawn': 'Versão retirada', 'release.deleted': 'Versão excluída', 'release.folder.saved': 'Pacote salvo na pasta FIRMWARE', 'folder.conflict': 'Versão repetida na pasta FIRMWARE', 'folder.invalid': 'Pacote inválido na pasta FIRMWARE', 'device.scanned': 'Dispositivo identificado', 'session.login': 'Acesso à plataforma', 'session.blocked': 'Acesso recusado: usuário bloqueado', 'session.failed': 'Tentativa de acesso com senha incorreta', 'artifact.downloaded': 'Arquivo baixado', 'flash.started': 'Gravação iniciada', 'flash.completed': 'Gravação concluída', 'flash.failed': 'Falha na gravação', 'flash.preflight_failed': 'Falha na validação USB', 'user.created': 'Usuário criado', 'user.updated': 'Usuário alterado', 'user.blocked': 'Usuário bloqueado', 'user.unblocked': 'Usuário desbloqueado', 'user.deleted': 'Usuário excluído', 'user.seeded': 'Administrador inicial criado', 'settings.brand': 'Identidade visual alterada', 'settings.folder': 'Pasta de firmwares alterada', 'settings.folder.missing': 'Pasta configurada não encontrada' };
type Category = 'all' | 'firmware' | 'device' | 'users' | 'access';
const categoryOf = (action: string): Category => action.startsWith('user.') ? 'users' : action.startsWith('settings.') ? 'firmware' : action.startsWith('session.') ? 'access' : action.startsWith('device.') || action.startsWith('flash.') || action.startsWith('critical.') ? 'device' : 'firmware';
const categories: [Category, string][] = [['all', 'Tudo'], ['firmware', 'Firmware'], ['device', 'Dispositivos'], ['users', 'Usuários'], ['access', 'Acessos']];
const time = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Manaus', dateStyle: 'short', timeStyle: 'medium' });

/** Registro de atividade da plataforma, em formato de livro-razão: hora, ação, detalhe. */
export function ActivityLedger({ events, onRefresh }: { events: AuditEvent[]; onRefresh: () => void }) {
  const [category, setCategory] = useState<Category>('all'); const [query, setQuery] = useState('');
  const visible = events.filter(event => (category === 'all' || categoryOf(event.action) === category) && `${actionLabels[event.action] ?? event.action} ${event.detail}`.toLowerCase().includes(query.toLowerCase()));
  return <section className="activity">
    <div className="toolbar">
      <label className="search-input"><Search size={16} /><input placeholder="Buscar no registro…" value={query} onChange={e => setQuery(e.target.value)} aria-label="Buscar na atividade" /></label>
      <div className="segmented" role="group" aria-label="Categoria">{categories.map(([id, label]) => <button key={id} className={category === id ? 'active' : ''} aria-pressed={category === id} onClick={() => setCategory(id)}>{label}</button>)}</div>
      <button className="btn secondary" onClick={onRefresh}><RefreshCw size={15} /> Atualizar</button>
    </div>
    <div className="ledger-list">
      {visible.map(event => <div className={`activity-item cat-${categoryOf(event.action)}`} key={event.id}>
        <time dateTime={event.createdAt} className="mono">{time(event.createdAt)}</time>
        <strong>{actionLabels[event.action] ?? event.action}</strong>
        <p title={event.detail}>{event.detail}</p>
      </div>)}
      {!visible.length && <div className="empty"><History size={22} /><strong>Nenhum registro</strong><p>{events.length ? 'Nada corresponde à busca ou à categoria.' : 'Cada publicação, leitura e gravação deixa um registro aqui.'}</p></div>}
    </div>
    <small className="ledger-foot">Mostrando os {events.length} registros mais recentes.</small>
  </section>;
}

export function AdminView({ tab, onTab, me, releases, events, folder, fresh, busy, onApprove, onChannel, onWithdraw, onDelete, onScan, onRefreshEvents, onFolderChanged, usersTick, notify, onError }: {
  tab: AdminTab; onTab: (tab: AdminTab) => void; me: Me; releases: Release[]; events: AuditEvent[]; folder: FolderState | null; fresh: Set<string>; busy: boolean;
  onApprove: (release: Release) => void; onChannel: (release: Release, channel: 'stable' | 'beta') => void; onWithdraw: (release: Release) => void;
  onDelete: (release: Release) => void; onScan: () => Promise<void>; onRefreshEvents: () => void; onFolderChanged: (state: FolderState) => void; usersTick: number; notify: (text: string) => void; onError: (text: string) => void;
}) {
  const [filter, setFilter] = useState<StatusFilter>('all'); const [query, setQuery] = useState('');
  const [scanning, setScanning] = useState(false);
  const now = useNow(5000);
  const sorted = useMemo(() => [...releases].sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [releases]);
  const visible = sorted.filter(release => matches(release, filter) && `${release.productName} ${release.version} ${release.hardware} ${release.chip} ${release.folder ?? ''}`.toLowerCase().includes(query.toLowerCase()));
  const problems = (folder?.conflicts ?? 0) + (folder?.invalid ?? 0);
  const pending = releases.filter(release => release.status !== 'withdrawn' && !release.engineeringApproval).length;
  const active = releases.filter(release => release.status !== 'withdrawn').length;
  const tabs: { id: AdminTab; label: string; icon: React.ReactNode; badge?: number; alert?: boolean }[] = [
    { id: 'versions', label: 'Versões', icon: <FileCode2 size={16} />, badge: releases.length },
    { id: 'folder', label: 'Pasta FIRMWARE', icon: <FolderSync size={16} />, badge: problems || undefined, alert: problems > 0 },
    { id: 'activity', label: 'Atividade', icon: <History size={16} /> },
    { id: 'users', label: 'Gestão de usuários', icon: <Users size={16} /> },
    { id: 'settings', label: 'Configurações', icon: <Settings2 size={16} /> },
  ];
  return <div className="admin">
    <dl className="ledger" aria-label="Resumo administrativo">
      <div className="metric"><dt>Versões no catálogo</dt><dd>{active}</dd><small>{releases.length - active} retirada(s)</small></div>
      <div className={`metric ${pending ? 'warn' : ''}`}><dt>Aguardando engenharia</dt><dd>{pending}</dd><small>{pending ? 'Aprove para liberar a gravação' : 'Fila limpa'}</small></div>
      <div className="metric"><dt>Pacotes em FIRMWARE</dt><dd>{folder?.packages ?? '—'}</dd><small>{folder?.watching ? `Monitorando · varredura ${timeAgo(folder.lastScan, now)}` : 'Aguardando monitor'}</small></div>
      <div className={`metric ${problems ? 'bad' : ''}`}><dt>Problemas na pasta</dt><dd>{problems}</dd><small>{problems ? 'Veja a aba Pasta FIRMWARE' : 'Nenhuma versão repetida'}</small></div>
    </dl>
    <div className="tabs" role="tablist" aria-label="Seções administrativas">
      {tabs.map(item => <button key={item.id} role="tab" id={`tab-${item.id}`} aria-selected={tab === item.id} aria-controls={`panel-${item.id}`} className={tab === item.id ? 'active' : ''} onClick={() => onTab(item.id)}>{item.icon}<span>{item.label}</span>{item.badge !== undefined && <small className={item.alert ? 'alert' : ''}>{item.badge}</small>}</button>)}
    </div>
    {tab === 'versions' && <section className="tabpanel" id="panel-versions" role="tabpanel" aria-labelledby="tab-versions">
      <div className="toolbar">
        <label className="search-input"><Search size={16} /><input placeholder="Buscar produto, versão, hardware ou pasta…" value={query} onChange={event => setQuery(event.target.value)} aria-label="Buscar versões" /></label>
        <div className="segmented" role="group" aria-label="Situação">{filters.map(([id, label]) => <button key={id} className={filter === id ? 'active' : ''} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>)}</div>
      </div>
      <div className="table release-table" role="table" aria-label="Versões de firmware">
        <div className="trow thead release-row head" role="row"><span>Produto</span><span>Versão</span><span>Situação</span><span>Pasta FIRMWARE</span><span>Criada</span><span>Ações</span></div>
        {visible.map(release => <div key={release.id} role="row" className={`trow release-row ${fresh.has(release.id) ? 'fresh' : ''} ${release.status === 'withdrawn' ? 'dim' : ''}`}>
          <div className="cell-main"><strong>{shortName(release.productName)}{fresh.has(release.id) && <em className="new-badge">novo</em>}</strong><small>{platformName(release.platform)} · {release.chip.toUpperCase()} · HW {release.hardware}</small></div>
          <span className="mono version-cell">v{release.version}</span>
          <div className="cell-status"><StatusTag release={release} />{release.engineeringApproval && <small title={`Validado por ${release.engineeringApproval.validatedBy}`}><ShieldCheck size={12} /> {release.engineeringApproval.validatedBy}</small>}</div>
          <span className="cell-folder mono" title={release.folder ? `FIRMWARE/${release.folder}` : 'Sem pacote na pasta'}>{release.folder ? release.folder : <em>— sem pacote</em>}</span>
          <span className="cell-date muted-cell" title={new Date(release.createdAt).toLocaleString('pt-BR')}>{timeAgo(release.createdAt, now)}</span>
          <div className="row-actions">
            {release.status !== 'withdrawn' && !release.engineeringApproval && <button className="btn accent small" disabled={busy} onClick={() => onApprove(release)}><ShieldCheck size={14} /> Aprovar</button>}
            {release.status === 'published' && <button className="btn secondary small" disabled={busy} onClick={() => onChannel(release, release.channel === 'stable' ? 'beta' : 'stable')}>{release.channel === 'stable' ? <><Undo2 size={14} /> Para beta</> : <><ArrowUpRight size={14} /> Estável</>}</button>}
            {release.status !== 'withdrawn' && <button className="btn secondary small" disabled={busy} onClick={() => onWithdraw(release)}>Retirar</button>}
            <button className="btn danger-outline small" disabled={busy} onClick={() => onDelete(release)} aria-label={`Excluir ${release.productName} v${release.version}`}><Trash2 size={14} /> Excluir</button>
          </div>
        </div>)}
        {!visible.length && <div className="empty"><Search size={22} /><strong>Nenhuma versão encontrada</strong><p>Ajuste a busca ou o filtro, ou publique um novo pacote.</p></div>}
      </div>
    </section>}
    {tab === 'folder' && <section className="tabpanel" id="panel-folder" role="tabpanel" aria-labelledby="tab-folder">
      <div className="folder-head">
        <div className="folder-path"><FolderOpen size={18} /><div><small>Pasta monitorada</small><strong className="mono">{folder?.dir ?? '…'}</strong></div>
          <button className="icon-button" aria-label="Copiar caminho" title="Copiar caminho" onClick={async () => notify((await copyText(folder?.dir ?? '')) ? 'Caminho copiado.' : 'Não foi possível copiar o caminho.')}><Copy size={16} /></button></div>
        <div className="folder-live"><span className={`status-pill ${folder?.watching ? '' : 'amber'}`}><span className="live-dot" />{folder?.watching ? 'Monitorando em tempo real' : 'Monitor parado'}</span><small>Última varredura {timeAgo(folder?.lastScan, now)}</small>
          <button className="btn secondary small" disabled={scanning} onClick={async () => { setScanning(true); try { await onScan(); } finally { setScanning(false); } }}>{scanning ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />} Varrer agora</button></div>
      </div>
      <div className="note folder-help"><FolderSync size={17} /><p>Copie para esta pasta uma subpasta com <strong>ploader.json</strong> e os arquivos do pacote. Ela é validada e aparece na plataforma em poucos segundos, na fila de engenharia. O botão <strong>Publicar firmware</strong> grava aqui automaticamente. <strong>Não pode haver duas pastas com a mesma versão</strong> do mesmo produto e hardware; excluir uma versão move a pasta para <span className="mono">.lixeira</span> do servidor.</p></div>
      <div className="folder-list">
        {folder?.entries.map(entry => <article key={entry.path} className={`folder-item ${entry.status}`}>
          <span className="folder-icon">{entry.status === 'synced' ? <CheckCircle2 size={17} /> : entry.status === 'waiting' ? <Clock3 size={17} /> : entry.status === 'imported' ? <Upload size={17} /> : entry.status === 'conflict' ? <AlertTriangle size={17} /> : <XCircle size={17} />}</span>
          <div className="folder-info"><strong className="mono">FIRMWARE/{entry.path}</strong><small>{entry.productName ? `${shortName(entry.productName)}${entry.version ? ` · v${entry.version}` : ''}${entry.hardware ? ` · HW ${entry.hardware}` : ''}` : 'Pacote sem identificação'}</small><p>{entry.message}</p></div>
          <span className={`tag ${folderLabels[entry.status].tone}`}><i />{folderLabels[entry.status].label}</span>
        </article>)}
        {folder && !folder.entries.length && <div className="empty"><FolderOpen size={22} /><strong>A pasta está vazia</strong><p>Publique um firmware ou copie um pacote Ploader para cá.</p></div>}
        {!folder && <div className="empty"><LoaderCircle className="spin" size={22} /><strong>Lendo a pasta…</strong></div>}
      </div>
    </section>}
    {tab === 'activity' && <div id="panel-activity" role="tabpanel" aria-labelledby="tab-activity"><ActivityLedger events={events} onRefresh={onRefreshEvents} /></div>}
    {tab === 'settings' && <div id="panel-settings" role="tabpanel" aria-labelledby="tab-settings"><SettingsPanel onFolderChanged={onFolderChanged} notify={notify} onError={onError} /></div>}
    {tab === 'users' && <div id="panel-users" role="tabpanel" aria-labelledby="tab-users"><UsersPanel me={me} tick={usersTick} notify={notify} onError={onError} /></div>}
  </div>;
}

type Selected = { manifest: Record<string, unknown>; files: File[]; folderName: string };
const normalizeVersion = (value: string) => value.trim().replace(/^[v=\s]+/, '').replace(/\+.*$/, '');
const slug = (value: string) => value.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

export function UploadModal({ products, onClose, onPublished }: { products: Product[]; onClose: () => void; onPublished: (release: Release) => Promise<void> }) {
  const [selected, setSelected] = useState<Selected | null>(null);
  const [product, setProduct] = useState('new'); const [productId, setProductId] = useState(''); const [name, setName] = useState('');
  const [hardware, setHardware] = useState('padrao'); const [channel, setChannel] = useState('beta'); const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const manifest = selected?.manifest ?? null;
  const declared = (manifest?.files as { file: string }[] | undefined) ?? [];
  const version = manifest ? normalizeVersion(String(manifest.version ?? '')) : '';
  const platform = manifest ? String(manifest.platform ?? '') : '';
  const config = (manifest?.[platform] ?? {}) as Record<string, unknown>;
  const chip = String(config.chip ?? config.device ?? config.mcu ?? '');
  const existingProduct = products.find(item => item.id === product);
  const effectiveId = existingProduct?.id ?? productId;
  const missing = declared.filter(item => !selected?.files.some(file => file.name === item.file));
  const duplicate = manifest ? products.flatMap(item => item.releases).find(release => release.productId === effectiveId && release.hardware === hardware && release.version === version) : undefined;
  const prerelease = /-/.test(version);
  const folderPath = effectiveId && version ? `FIRMWARE/${effectiveId}/${version}${hardware === 'padrao' ? '' : `__hw-${hardware}`}` : '';
  const blocker = !manifest ? '' : duplicate ? `A versão ${version} já existe para ${shortName(duplicate.productName)} (HW ${hardware}). Cada versão só pode ter uma pasta: use outro número de versão.` :
    missing.length ? `Arquivo declarado no ploader.json não foi selecionado: ${missing.map(item => item.file).join(', ')}.` :
    channel === 'stable' && prerelease ? 'Versões de pré-lançamento devem ser publicadas no canal beta.' : '';
  const pick = async (files: File[]) => {
    setError(''); setSelected(null);
    try {
      const file = files.find(item => item.name === 'ploader.json');
      if (!file) throw new Error('A seleção deve conter o arquivo ploader.json.');
      const parsed = JSON.parse((await file.text()).replace(/^﻿/, '')) as Record<string, unknown>;
      if (!Array.isArray(parsed.files)) throw new Error('Manifesto sem lista de arquivos.');
      const folderName = file.webkitRelativePath ? file.webkitRelativePath.split('/')[0] : '';
      setSelected({ manifest: parsed, files, folderName });
      const manifestName = String(parsed.name ?? '');
      const match = products.find(item => item.id === slug(folderName) || item.name.trim().toLowerCase() === manifestName.trim().toLowerCase());
      setProduct(match?.id ?? 'new'); setName(manifestName); setProductId(slug(folderName) || slug(manifestName));
    } catch (e) { setError(errorMessage(e)); }
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!manifest || blocker) return;
    setBusy(true); setError('');
    try {
      const data = new FormData();
      data.append('metadata', JSON.stringify({ productId: effectiveId, productName: existingProduct?.name ?? name, hardware, channel, notes }));
      data.append('manifest', JSON.stringify(manifest));
      for (const item of declared) { const file = selected!.files.find(candidate => candidate.name === item.file)!; data.append('file', file, file.name); }
      const result = await api<{ release: Release }>('/admin/releases', { method: 'POST', body: data });
      await onPublished(result.release);
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return <Modal title="Publicar firmware" subtitle="O pacote é validado, salvo na pasta FIRMWARE e enviado para a engenharia." onClose={() => { if (!busy) onClose(); }} wide>
    <form className="upload-form" onSubmit={submit}>
      <div className="upload-drop-row">
        <label className={`upload-drop ${manifest ? 'ready' : ''}`}><div className="upload-icon"><Upload size={25} /></div>
          <strong>{manifest ? `${shortName(String(manifest.name ?? 'Pacote'))} · v${version}` : 'Escolha a pasta do pacote'}</strong>
          <span>{manifest ? `${platformName(platform)}${chip ? ` · ${chip}` : ''} · ${selected!.files.length} arquivo(s) na seleção` : 'Pasta com ploader.json + arquivos .bin ou .hex'}</span>
          <input aria-label="Selecionar pasta de firmware" type="file" multiple {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)} disabled={busy} onChange={event => { void pick(Array.from(event.target.files ?? [])); event.target.value = ''; }} /></label>
        <label className="pick-files">ou selecionar os arquivos um a um<input aria-label="Selecionar arquivos do firmware" type="file" multiple hidden disabled={busy} onChange={event => { void pick(Array.from(event.target.files ?? [])); event.target.value = ''; }} /></label>
      </div>
      {manifest && <div className="package-summary">{declared.map(item => { const file = selected!.files.find(candidate => candidate.name === item.file); return <div key={item.file} className={file ? '' : 'missing'}><FileCode2 size={15} /><strong>{item.file}</strong><span>{file ? bytes(file.size) : 'não selecionado'}</span>{file ? <CheckCircle2 size={15} /> : <XCircle size={15} />}</div>; })}</div>}
      <label>Produto<select aria-label="Produto" value={product} onChange={event => setProduct(event.target.value)} disabled={busy}><option value="new">Criar um novo produto</option>{products.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      {product === 'new' && <div className="form-grid"><label>Nome do produto<input value={name} onChange={event => setName(event.target.value)} required maxLength={160} disabled={busy} /></label><label>Identificador<input value={productId} onChange={event => setProductId(event.target.value)} required pattern="[a-z0-9][a-z0-9_-]{1,79}" disabled={busy} /></label></div>}
      <div className="form-grid"><label>Revisão de hardware<input value={hardware} onChange={event => setHardware(event.target.value)} required pattern="[a-zA-Z0-9._-]{1,40}" disabled={busy} /></label><label>Canal de distribuição<select aria-label="Canal de distribuição" value={channel} onChange={event => setChannel(event.target.value)} disabled={busy}><option value="beta">Beta — em validação</option><option value="stable">Estável — para distribuição</option></select></label></div>
      <label>O que mudou nesta versão?<textarea rows={3} value={notes} onChange={event => setNotes(event.target.value)} placeholder="Melhorias, correções e observações para a equipe…" maxLength={12000} disabled={busy} /></label>
      {folderPath && !blocker && <div className="info-strip"><FolderOpen size={18} /><p>Será salvo em <strong className="mono">{folderPath}</strong> dentro da pasta do servidor e ficará aguardando a validação da engenharia. Hashes SHA-256 do manifesto são conferidos; uma versão publicada não pode ser substituída.</p></div>}
      {blocker && <div role="alert" className="error-box">{blocker}</div>}
      {error && <div role="alert" className="error-box">{error}</div>}
      <div className="modal-actions"><button type="button" className="btn secondary" disabled={busy} onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy || !manifest || !!blocker}>{busy ? <LoaderCircle className="spin" size={17} /> : <Upload size={17} />}{busy ? 'Validando e salvando…' : 'Salvar em FIRMWARE e enviar'}</button></div>
    </form>
  </Modal>;
}
