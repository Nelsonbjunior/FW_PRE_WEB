import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowDownToLine, ArrowRight, ChevronRight, CheckCircle2, CircleHelp, Copy, Fingerprint, FileCode2, FolderSync, LayoutGrid, List, LoaderCircle, LockKeyhole, Menu, PackagePlus, PlugZap, RefreshCw, Search, ShieldCheck, Terminal, Usb, X, Zap, ArrowUpRight } from 'lucide-react';
import type { AuditEvent, FolderState, Product, Release, ScanResult, SyncSummary } from '../shared/types.ts';
import { isManagerRole } from '../shared/users.ts';
import { NETWORK_ERROR, api, download } from './api.ts';
import { cssVars } from './css-vars.ts';
import { closeUsbSession, flashCritical, flashUpdate, scanUsb, serialAvailable } from './usb-api.ts';
const AvrModal = lazy(() => import('./flash-modals.tsx').then(m => ({ default: m.AvrModal })));
const JlinkModal = lazy(() => import('./flash-modals.tsx').then(m => ({ default: m.JlinkModal })));
const FlashProgressModal = lazy(() => import('./flash-modals.tsx').then(m => ({ default: m.FlashProgressModal })));
const AdminView = lazy(() => import('./admin.tsx').then(m => ({ default: m.AdminView })));
const UploadModal = lazy(() => import('./admin.tsx').then(m => ({ default: m.UploadModal })));
import type { AdminTab } from './admin.tsx';
const FlashDialog = lazy(() => import('./flash-dialog.tsx').then(m => ({ default: m.FlashDialog })));
import { Login, Sidebar, toMe } from './shell.tsx';
import type { Me, NavId, NavItem } from './shell.tsx';
import { ConfirmModal, Modal, StatusTag, bytes, copyText, dateTime, errorMessage, platformCode, platformName, relativeDate, shortName, timeAgo, useNow } from './ui.tsx';
import type { UsbSession } from './usb-api.ts';

type View = NavId;
const labels: Record<View, string> = { overview: 'Visão geral', repository: 'Repositório', device: 'Dispositivo USB', admin: 'Gestão de firmwares' };
const adminTabs: Record<string, AdminTab> = { versoes: 'versions', pasta: 'folder', atividade: 'activity', usuarios: 'users', configuracoes: 'settings' };
const adminSlug: Record<AdminTab, string> = { versions: 'versoes', folder: 'pasta', activity: 'atividade', users: 'usuarios', settings: 'configuracoes' };
const viewSlug: Record<View, string> = { overview: 'geral', repository: 'repositorio', device: 'usb', admin: 'admin' };
function parseHash(): { view: View; tab: AdminTab } {
  const [first = '', second = ''] = window.location.hash.replace(/^#\/?/, '').toLowerCase().split('/');
  const view = (Object.keys(viewSlug) as View[]).find(key => viewSlug[key] === first) ?? 'overview';
  return { view, tab: adminTabs[second] ?? 'versions' };
}
const canRecoverHorimeter = (scan: ScanResult | null, release: Release): boolean =>
  scan?.status === 'unknown' && release.productId === '020-horimetro_triel' &&
  scan.evidence.chip.toLowerCase() === 'esp32' && scan.evidence.appCount === 1 &&
  scan.evidence.descriptor?.project === 'horimeter' &&
  scan.evidence.partitionAddress === release.artifacts.find(artifact => artifact.descriptor)?.address;
const latestOf = (product: Product) => product.releases.find(release => release.status === 'published' && release.channel === 'stable') ?? product.releases.find(release => release.status === 'published');
const lastActivity = (product: Product) => product.releases.reduce((latest, release) => release.createdAt > latest ? release.createdAt : latest, '');
type Notice = { text: string; tone: 'ok' | 'warn' };
type Confirm = { kind: 'delete' | 'withdraw'; release: Release };
type StatusFilter = 'all' | 'stable' | 'beta' | 'pending';
type SortMode = 'recent' | 'name' | 'versions';
const stored = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const keep = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* armazenamento indisponível */ } };

export function App() {
  const [me, setMe] = useState<Me | null>(null); const [initializing, setInitializing] = useState(true);
  const first = parseHash();
  const [view, setView] = useState<View>(first.view); const [adminTab, setAdminTab] = useState<AdminTab>(first.tab);
  const [products, setProducts] = useState<Product[]>([]);
  const [criticalReleases, setCriticalReleases] = useState<Release[]>([]);
  const [events, setEvents] = useState<AuditEvent[]>([]); const [loaded, setLoaded] = useState(false);
  const [search, setSearch] = useState(''); const [filter, setFilter] = useState('all'); const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sort, setSort] = useState<SortMode>('recent'); const [layout, setLayout] = useState<'grid' | 'list'>(stored('fw.layout') === 'grid' ? 'grid' : 'list');
  const [modal, setModal] = useState<'upload' | 'guide' | null>(null); const [detail, setDetail] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [flashTitle, setFlashTitle] = useState('');
  const [jlinkTarget, setJlinkTarget] = useState<Release | null>(null);
  const [avrTarget, setAvrTarget] = useState<Release | null>(null);
  const [flashTarget, setFlashTarget] = useState<Release | null>(null);
  const [logs, setLogs] = useState<string[]>([]); const [session, setSession] = useState<UsbSession | null>(null);
  const [scan, setScan] = useState<ScanResult | null>(null); const [progress, setProgress] = useState(0);
  const [collapsed, setCollapsed] = useState(() => { const saved = stored('fw.nav.collapsed'); return saved !== null ? saved === '1' : window.innerWidth < 1180; });
  const [drawer, setDrawer] = useState(false);
  const [sync, setSync] = useState<SyncSummary | null>(null); const [folder, setFolder] = useState<FolderState | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set()); const [live, setLive] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const consoleRef = useRef<HTMLPreElement>(null); const searchRef = useRef<HTMLInputElement>(null);
  const knownIds = useRef<Set<string> | null>(null); const ticket = useRef(0); const viewRef = useRef<View>(first.view); const meRef = useRef<Me | null>(null);
  const now = useNow(5000);
  const manager = isManagerRole(me?.role);
  meRef.current = me;
  const notify = (text: string, tone: Notice['tone'] = 'ok') => setNotice({ text, tone });
  const markFresh = (ids: string[]) => {
    setFresh(current => new Set([...current, ...ids]));
    window.setTimeout(() => setFresh(current => { const next = new Set(current); ids.forEach(id => next.delete(id)); return next; }), 90_000);
  };
  const refresh = async () => {
    const mine = ++ticket.current;
    const admin = isManagerRole(meRef.current?.role);
    const [catalog, activity, critical, folderState] = await Promise.all([api<{ products: Product[]; sync: SyncSummary }>('/catalog'),
      admin ? api<{ events: AuditEvent[] }>('/events') : Promise.resolve({ events: [] as AuditEvent[] }), api<{ releases: Release[] }>('/critical'),
      admin && viewRef.current === 'admin' ? api<FolderState>('/admin/folder') : Promise.resolve(null)]);
    if (mine !== ticket.current) return;
    setProducts(catalog.products); setSync(catalog.sync); setEvents(activity.events); setCriticalReleases(critical.releases); if (folderState) setFolder(folderState); setLoaded(true);
    const all = catalog.products.flatMap(product => product.releases);
    if (knownIds.current) {
      const added = all.filter(release => !knownIds.current!.has(release.id));
      if (added.length) { markFresh(added.map(release => release.id)); notify(added.length === 1 ? `Novo na plataforma: ${shortName(added[0].productName)} v${added[0].version}.` : `${added.length} novas versões chegaram à plataforma.`); }
    }
    knownIds.current = new Set(all.map(release => release.id));
  };
  const refreshRef = useRef(refresh); refreshRef.current = refresh;
  const quietRefresh = () => refreshRef.current().catch(e => { if (errorMessage(e).startsWith('Entre para acessar')) setMe(null); });
  const go = (next: View, tab?: AdminTab) => {
    const nextTab = tab ?? adminTab;
    setView(next); if (tab) setAdminTab(tab); setDrawer(false);
    const hash = `#/${viewSlug[next]}${next === 'admin' ? `/${adminSlug[nextTab]}` : ''}`;
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
  };
  useEffect(() => { api<Me>('/me').then(result => setMe(toMe(result))).catch(() => {}).finally(() => setInitializing(false)); }, []);
  useEffect(() => { const sync = () => { const next = parseHash(); setView(next.view); setAdminTab(next.tab); }; window.addEventListener('popstate', sync); return () => window.removeEventListener('popstate', sync); }, []);
  useEffect(() => { if (me && view === 'admin' && !manager) go('overview'); }, [me, view]);
  useEffect(() => { viewRef.current = view; if (me && manager && view === 'admin') api<FolderState>('/admin/folder').then(setFolder).catch(e => setError(errorMessage(e))); }, [view, me]);
  useEffect(() => { if (me) refresh().catch(e => setError(errorMessage(e))); }, [me]);
  useEffect(() => {
    if (!me) return;
    let timer: number | undefined;
    const schedule = () => { window.clearTimeout(timer); timer = window.setTimeout(() => { void quietRefresh(); }, 250); };
    const source = new EventSource('/api/stream');
    source.onopen = () => { setLive('online'); setError(current => current === NETWORK_ERROR ? '' : current); schedule(); };
    source.onerror = () => setLive(source.readyState === EventSource.CLOSED ? 'offline' : 'connecting');
    source.addEventListener('catalog', event => {
      try { const data = JSON.parse((event as MessageEvent<string>).data) as { problems?: { message: string }[] }; if (data.problems?.length && isManagerRole(meRef.current?.role)) notify(`Pasta FIRMWARE: ${data.problems[0].message}`, 'warn'); } catch { /* aviso sem detalhes */ }
      schedule();
    });
    const poll = window.setInterval(schedule, 30_000);
    const visible = () => { if (document.visibilityState === 'visible') schedule(); };
    document.addEventListener('visibilitychange', visible);
    return () => { window.clearTimeout(timer); window.clearInterval(poll); document.removeEventListener('visibilitychange', visible); source.close(); };
  }, [me]);
  useEffect(() => { if (consoleRef.current) consoleRef.current.scrollTop = consoleRef.current.scrollHeight; }, [logs]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(null), notice.tone === 'warn' ? 10000 : 6500); return () => clearTimeout(timer); }, [notice]);
  useEffect(() => { const prevent = (event: BeforeUnloadEvent) => { if (busy) event.preventDefault(); }; window.addEventListener('beforeunload', prevent); return () => window.removeEventListener('beforeunload', prevent); }, [busy]);
  useEffect(() => { if (!('serial' in navigator)) return; const disconnected = () => { setSession(null); setScan(null); notify('Conexão USB encerrada. Faça um novo scan.'); }; navigator.serial.addEventListener('disconnect', disconnected); return () => navigator.serial.removeEventListener('disconnect', disconnected); }, []);
  useEffect(() => { if (!drawer) return; const esc = (event: KeyboardEvent) => { if (event.key === 'Escape') setDrawer(false); }; document.addEventListener('keydown', esc); return () => document.removeEventListener('keydown', esc); }, [drawer]);
  useEffect(() => {
    if (!me) return;
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== '/' || event.ctrlKey || event.metaKey || modal || target?.closest('input,textarea,select')) return;
      event.preventDefault(); go('repository'); window.setTimeout(() => searchRef.current?.focus(), 30);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [me, modal]);
  const toggleNav = () => { const next = !collapsed; setCollapsed(next); keep('fw.nav.collapsed', next ? '1' : '0'); };
  const log = (text: string) => setLogs(current => [...current.slice(-299), text]);
  const flashLog = (_text: string) => {}; // Keep React rendering out of the time-sensitive UART exchange.
  const connect = async () => { if (busy) return; const previous = session; const preferredPort = previous?.port; setBusy(true); setError(''); setLogs([]); setProgress(0); setSession(null); setScan(null); try { if (previous) await closeUsbSession(previous); const connected = await scanUsb(log, preferredPort); setSession(connected); setScan(connected.result); notify('Conexão USB persistente ativa. A placa está no modo de gravação até desconectar.'); await quietRefresh(); } catch (e) { if (e instanceof DOMException && e.name === 'NotFoundError') log('Seleção de porta cancelada.'); else setError(errorMessage(e)); } finally { setBusy(false); } };
  const disconnectUsb = async () => { if (!session || busy) return; setBusy(true); try { await closeUsbSession(session); setSession(null); setScan(null); notify('USB desconectado. O firmware da placa foi reiniciado.'); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); } };
  const update = async (reinstall = false) => {
    if (!session || busy || !scan?.latest) return;
    const action = reinstall ? 'Regravar' : 'Atualizar';
    const question = reinstall ? `Regravar a versao v${scan.installed?.version} de ${scan.installed?.productName}? Isso restaura os arquivos do firmware, sem apagar toda a flash nem os dados fora dos enderecos do pacote.` : `Atualizar ${scan.installed?.productName} de v${scan.installed?.version} para v${scan.latest.version}?`;
    if (!window.confirm(`${action} firmware?\n\n${question}\n\nMantenha a alimentacao e o USB conectados ate a conclusao. A placa sera reiniciada.`)) return;
    setBusy(true); setError(''); setProgress(1); setLogs([]); setFlashTitle(`${action} ${scan.installed?.productName} para v${scan.latest.version}`);
    try { const release = await flashUpdate(session, flashLog, setProgress, reinstall); setFlashTitle(''); notify(`v${release.version} gravada; MD5 validado e placa reiniciada. Reescaneie para confirmar o build.`); setSession(null); setScan(null); await refresh(); }
    catch (e) { setError(errorMessage(e)); if (!session.connection) { setSession(null); setScan(null); } }
    finally { setBusy(false); setFlashTitle(''); }
  };
  if (initializing) return <div className="loading-screen"><LoaderCircle className="spin" size={18} /> Preparando a central…</div>;
  if (!me) return <Login onLogin={setMe} />;
  const releases = products.flatMap(product => product.releases);
  const detailProduct = detail ? products.find(product => product.id === detail) ?? null : null;
  const avrRelease = releases.find(release => release.platform === 'avr' && release.status === 'published' && release.channel === 'stable' && release.chip === 'm328p');
  const stableCount = releases.filter(release => release.channel === 'stable' && release.status === 'published').length;
  const engineeringQueue = releases.filter(release => release.status !== 'withdrawn' && !release.engineeringApproval);
  const flashState = (release: Release): { ok: boolean; reason: string; label: string } => release.platform === 'esp'
    ? { ok: release.status === 'published' && criticalReleases.some(item => item.id === release.id), label: 'Gravar no ESP32 via USB', reason: 'Somente versões estáveis e aprovadas pela engenharia podem ser gravadas.' }
    : release.platform === 'avr' ? { ok: release.status === 'published', label: 'Gravar Arduino Nano / Uno via USB', reason: 'Versão indisponível.' }
    : { ok: release.status === 'published' && !!release.engineeringApproval, label: 'Gravar LPC11XXX via J-Link', reason: 'Aguardando aprovação da engenharia.' };
  const flashFor = (product: Product): Release | null => { const options = product.releases.filter(release => flashState(release).ok); return options.find(release => release.channel === 'stable') ?? options[0] ?? null; };
  const startFlash = (release: Release) => { setDetail(null); if (release.platform === 'esp') setFlashTarget(release); else if (release.platform === 'avr') setAvrTarget(release); else setJlinkTarget(release); };
  const problems = (sync?.conflicts ?? 0) + (sync?.invalid ?? 0);
  const recent = [...releases].filter(release => release.status !== 'withdrawn').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 7);
  const byActivity = [...products].sort((a, b) => lastActivity(b).localeCompare(lastActivity(a)));
  const textMatch = (product: Product) => `${product.name} ${product.chip} ${product.id}`.toLowerCase().includes(search.toLowerCase());
  const statusMatch = (product: Product) => statusFilter === 'all' || product.releases.some(release => statusFilter === 'pending' ? release.status === 'pending' : release.status === 'published' && release.channel === statusFilter);
  const visibleProducts = products.filter(product => (filter === 'all' || product.platform === filter) && textMatch(product) && statusMatch(product))
    .sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name, 'pt-BR') : sort === 'versions' ? b.releases.length - a.releases.length || a.name.localeCompare(b.name, 'pt-BR') : lastActivity(b).localeCompare(lastActivity(a)));
  const platformCount = (platform: string) => products.filter(product => (platform === 'all' || product.platform === platform) && textMatch(product) && statusMatch(product)).length;
  const navigate = (next: View) => go(next);
  const setLayoutMode = (mode: 'grid' | 'list') => { setLayout(mode); keep('fw.layout', mode); };
  const changeChannel = async (release: Release, channel: 'stable' | 'beta') => { try { await api(`/releases/${release.id}/channel`, { method: 'POST', body: JSON.stringify({ channel }) }); await refresh(); notify(`v${release.version} movida para ${channel === 'stable' ? 'estável' : 'beta'}.`); } catch (e) { setError(errorMessage(e)); } };
  const approveEngineering = async (release: Release) => { if (!window.confirm(`Confirmo que a engenharia validou os binários, chip, revisão de hardware e mapa de memória de ${release.productName} v${release.version}? A aprovação será registrada e o pacote poderá ser gravado quando estiver estável.`)) return; setBusy(true); setError(''); try { await api(`/releases/${release.id}/engineering-approve`, { method: 'POST', body: '{}' }); await refresh(); notify(`${release.productName} v${release.version} aprovado pela engenharia.`); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); } };
  const flashCriticalPackage = async (release: Release) => {
    if (!session || !scan || busy || release.platform !== 'esp' || (!scan.installed && !canRecoverHorimeter(scan, release))) return false;
    const message = `Substituir o firmware de ${scan.installed?.productName ?? 'horimetro com build nao cadastrado'} v${scan.installed?.version ?? scan.evidence.descriptor?.version ?? '?'} pelo pacote ${release.productName} v${release.version}?\n\nA engenharia aprovou este pacote. Chip, tabela de particoes e integridade serao conferidos antes da gravacao. Dados nas areas sobrescritas pelo pacote serao substituidos.`;
    if (!window.confirm(message)) return false;
    setBusy(true); setError(''); setProgress(1); setLogs([]); setFlashTitle(`Gravando ${release.productName} v${release.version}`);
    try { const written = await flashCritical(session, release.id, flashLog, setProgress); setFlashTitle(''); notify(`${written.productName} v${written.version} gravado; MD5 validado e placa reiniciada. Reescaneie para confirmar.`); setSession(null); setScan(null); await refresh(); return true; }
    catch (e) { setError(errorMessage(e)); if (!session.connection) { setSession(null); setScan(null); } return false; }
    finally { setBusy(false); setFlashTitle(''); }
  };
  const withdraw = async (release: Release) => { await api(`/releases/${release.id}/withdraw`, { method: 'POST', body: '{}' }); await refresh(); setConfirm(null); notify('Versão retirada. O histórico foi preservado.'); };
  const deleteRelease = async (release: Release) => { const result = await api<{ trash: string | null }>(`/admin/releases/${release.id}`, { method: 'DELETE' }); await refresh(); setConfirm(null); notify(`${shortName(release.productName)} v${release.version} excluída.${result.trash ? ` Cópia de segurança em ${result.trash}.` : ''}`); };
  const saveFile = async (release: Release, key: string, name: string) => { try { const file = await download(release.id, key); const url = URL.createObjectURL(new Blob([Uint8Array.from(file).buffer])); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); } catch (e) { setError(errorMessage(e)); } };
  const scanFolder = async () => { try { setFolder(await api<FolderState>('/admin/folder/scan', { method: 'POST', body: '{}' })); } catch (e) { setError(errorMessage(e)); } };
  const logout = async () => { if (busy) return; if (session) await closeUsbSession(session); await api('/logout', { method: 'POST', body: '{}' }); setMe(null); setProducts([]); setFolder(null); setEvents([]); setLoaded(false); knownIds.current = null; setSession(null); setScan(null); go('overview'); };
  const heading: Record<View, [string, string]> = {
    overview: ['Visão geral', 'Estado do catálogo, da pasta FIRMWARE e do equipamento conectado.'],
    repository: ['Repositório', 'Consulte, baixe e grave: ESP32 e Arduino pelo USB, LPC pelo J-Link.'],
    device: ['Dispositivo USB', 'Identifique o build instalado e descubra atualizações compatíveis.'],
    admin: ['Gestão de firmwares', 'Versões, pasta FIRMWARE, atividade, usuários e configurações. Apenas Administrador e Gerente.'],
  };
  const navItems: NavItem[] = [
    { id: 'overview', label: labels.overview }, { id: 'repository', label: 'Repositório', count: products.length }, { id: 'device', label: labels.device },
    ...(manager ? [{ id: 'admin' as const, label: labels.admin, count: problems || engineeringQueue.length, alert: problems > 0 }] : []),
  ];
  const devicePanel = <section className={`block device-panel ${session ? 'identified' : ''}`}>
    <header><h2>Conexão USB</h2><span className={`status-pill ${busy ? 'amber' : ''}`}><span className="live-dot" />{busy ? 'Em operação' : session ? 'USB persistente ativo' : 'Aguardando USB'}</span></header>
    <div className="device-body">
      <div className="device-readout"><Usb size={22} strokeWidth={1.6} /><div><h3>{busy ? 'Conectando ao equipamento…' : scan?.installed ? shortName(scan.installed.productName) : session ? 'Identificação inconclusiva' : 'Nenhum equipamento identificado'}</h3><p>{scan ? scan.message : 'Conecte o cabo USB, selecione a porta e a central identifica o firmware instalado.'}</p></div></div>
      {scan?.installed && <dl className="version-pair"><div><dt>Instalada</dt><dd className="mono">v{scan.installed.version}</dd></div><ArrowRight size={16} aria-hidden="true" /><div><dt>Estável</dt><dd className="mono">{scan.latest ? `v${scan.latest.version}` : '—'}</dd></div></dl>}
      <div className="actions"><button className="btn primary" disabled={busy || !serialAvailable()} onClick={connect}>{busy ? <LoaderCircle className="spin" size={16} /> : <Usb size={16} />}{session ? 'Escanear novamente' : 'Conectar dispositivo ESP32'}</button>
        {avrRelease && <button className="btn secondary" disabled={busy || !serialAvailable()} onClick={() => setAvrTarget(avrRelease)}><Usb size={15} /> Arduino Nano / Uno</button>}
        {scan?.status === 'update' && <button className="btn accent" onClick={() => update(false)} disabled={busy}><ArrowDownToLine size={15} /> Atualizar para v{scan.latest?.version}</button>}
        {scan?.status === 'current' && <button className="btn secondary" onClick={() => update(true)} disabled={busy}><RefreshCw size={15} /> Regravar v{scan.installed?.version}</button>}
        {session && <button className="btn secondary" onClick={disconnectUsb} disabled={busy}><PlugZap size={15} /> Desconectar e iniciar firmware</button>}</div>
      <small className="footnote">{!serialAvailable() ? 'Use Chrome ou Edge no computador, com HTTPS.' : session ? 'USB persistente no modo de gravação. Desconecte para iniciar a aplicação.' : 'ESP32 · Chrome / Edge · Scan sem gravação da flash.'}</small>
    </div>
    {busy && <div className="progress-track"><span ref={cssVars({ '--w': `${progress || 4}%` })} /></div>}
  </section>;
  return <div className={`app-shell ${collapsed ? 'nav-collapsed' : ''}`}>
    <Sidebar items={navItems} view={view} onNavigate={navigate} collapsed={collapsed} onToggle={toggleNav} drawer={drawer} onCloseDrawer={() => setDrawer(false)} me={me} onLogout={logout} live={live} />
    <div className="workspace">
      <header className="topbar">
        <button className="icon-button mobile-menu" aria-label="Abrir menu" onClick={() => setDrawer(true)}><Menu size={20} /></button>
        <nav className="crumbs" aria-label="Você está em"><span>Premium</span><ChevronRight size={13} /><strong>{labels[view]}</strong></nav>
        <div className="topbar-right">
          <button className="icon-button" aria-label="Atualizar dados" title="Atualizar dados" onClick={() => { void quietRefresh(); }}><RefreshCw size={16} /></button>
          <button className="icon-button" aria-label="Abrir guia" title="Como funciona" onClick={() => setModal('guide')}><CircleHelp size={17} /></button>
        </div>
      </header>
      <main>
        <div className="page-head"><div><h1>{heading[view][0]}</h1><p>{heading[view][1]}</p></div>
          {view === 'admin' && manager && <button className="btn primary" onClick={() => setModal('upload')}><PackagePlus size={16} /> Publicar firmware</button>}</div>
        {error && <div className="error-box page-error" role="alert"><AlertTriangle size={17} /><span>{error}</span><button aria-label="Fechar erro" onClick={() => setError('')}><X size={16} /></button></div>}
        {view === 'overview' && <>
          <dl className="ledger" aria-label="Indicadores">
            <Metric label="Produtos" value={products.length} detail="no repositório" loading={!loaded} />
            <Metric label="Versões publicadas" value={releases.filter(release => release.status === 'published').length} detail="histórico preservado" loading={!loaded} />
            <Metric label="Estáveis" value={stableCount} detail="prontas para distribuir" loading={!loaded} />
            <Metric label="Aguardando engenharia" value={engineeringQueue.length} detail={engineeringQueue.length ? (manager ? 'Aprovar na administração' : 'Em validação') : 'Fila limpa'} tone={engineeringQueue.length ? 'amber' : undefined} loading={!loaded} onClick={manager ? () => go('admin', 'versions') : undefined} />
          </dl>
          <SyncLine sync={sync} live={live} now={now} onOpen={manager ? () => go('admin', 'folder') : undefined} />
          <div className="split">
            <section className="block"><header><h2>Equipamentos</h2><button className="link" onClick={() => navigate('repository')}>Ver repositório <ArrowRight size={14} /></button></header>
              <div className="compact-products">{!loaded && [0, 1, 2].map(index => <div key={index} className="skeleton-row" />)}{byActivity.slice(0, 7).map(product => <ProductRow key={product.id} product={product} isNew={product.releases.some(release => fresh.has(release.id))} onClick={() => setDetail(product.id)} />)}
                {loaded && !products.length && <div className="empty"><strong>Nenhum firmware ainda</strong><p>{manager ? 'Publique pela Gestão de firmwares ou copie um pacote para a pasta FIRMWARE.' : 'Aguarde a equipe publicar a primeira versão.'}</p></div>}</div></section>
            <div className="side-stack">
              <section className="block news-panel"><header><h2>Chegando agora</h2><span className="live-chip"><span className="live-dot" /> ao vivo</span></header>
                <div className="news-list">{recent.map(release => <button key={release.id} className={`news-item ${fresh.has(release.id) ? 'fresh' : ''}`} onClick={() => setDetail(release.productId)}><span className="plat" data-p={release.platform}>{platformCode(release.platform)}</span><div><strong>{shortName(release.productName)}<span className="mono"> v{release.version}</span>{fresh.has(release.id) && <em className="new-badge">novo</em>}</strong><small>{timeAgo(release.createdAt, now)} · HW {release.hardware}</small></div><StatusTag release={release} /></button>)}
                  {loaded && !recent.length && <p className="muted pad">Nenhuma versão cadastrada.</p>}</div></section>
              <DeviceStrip session={session} scan={scan} busy={busy} onConnect={connect} onDisconnect={disconnectUsb} />
            </div>
          </div></>}
        {view === 'repository' && <>
          <div className="toolbar"><label className="search-input"><Search size={16} /><input ref={searchRef} placeholder="Buscar por produto, chip ou código…" value={search} onChange={event => setSearch(event.target.value)} /><kbd title="Atalho de teclado">/</kbd></label>
            <div className="segmented" role="group" aria-label="Plataforma">{[['all', 'Todos'], ['esp', 'Espressif'], ['avr', 'Arduino AVR'], ['jlink', 'ARM / J-Link']].map(([id, label]) => <button key={id} className={filter === id ? 'active' : ''} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}<small>{platformCount(id)}</small></button>)}</div></div>
          <div className="toolbar sub"><div className="segmented flat" role="group" aria-label="Filtrar por situação">{([['all', 'Todas as situações'], ['stable', 'Estáveis'], ['beta', 'Beta'], ['pending', 'Em análise']] as const).map(([id, label]) => <button key={id} className={statusFilter === id ? 'active' : ''} aria-pressed={statusFilter === id} onClick={() => setStatusFilter(id)}>{label}</button>)}</div>
            <div className="toolbar-right"><span className="result-count">{visibleProducts.length} de {products.length} produto(s)</span><label className="sort-select">Ordenar<select value={sort} onChange={event => setSort(event.target.value as SortMode)}><option value="recent">Mais recentes</option><option value="name">Nome</option><option value="versions">Mais versões</option></select></label>
              <div className="segmented icons" role="group" aria-label="Layout"><button className={layout === 'list' ? 'active' : ''} aria-label="Lista" aria-pressed={layout === 'list'} onClick={() => setLayoutMode('list')}><List size={15} /></button><button className={layout === 'grid' ? 'active' : ''} aria-label="Cartões" aria-pressed={layout === 'grid'} onClick={() => setLayoutMode('grid')}><LayoutGrid size={15} /></button></div></div></div>
          <DeviceStrip session={session} scan={scan} busy={busy} onConnect={connect} onDisconnect={disconnectUsb} />
          {layout === 'list' && visibleProducts.length > 0 && <div className="product-head" aria-hidden="true"><span>Produto</span><span>Situação</span><span>Versões</span><span>Ação</span></div>}
          <div className={`product-grid ${layout}`}>{!loaded && [0, 1, 2].map(index => <div key={index} className="skeleton-card" />)}{visibleProducts.map(product => <ProductCard key={product.id} product={product} now={now} isNew={product.releases.some(release => fresh.has(release.id))} flash={flashFor(product)} busy={busy} onFlash={startFlash} onApprove={manager ? () => go('admin', 'versions') : undefined} onClick={() => setDetail(product.id)} />)}</div>
          {loaded && !visibleProducts.length && <div className="empty"><Search size={22} /><strong>Nenhum produto encontrado</strong><p>Tente outro termo ou limpe os filtros. Novos pacotes copiados para a pasta FIRMWARE aparecem aqui automaticamente.</p>{(search || filter !== 'all' || statusFilter !== 'all') && <button className="btn secondary small" onClick={() => { setSearch(''); setFilter('all'); setStatusFilter('all'); }}>Limpar filtros</button>}</div>}</>}
        {view === 'device' && <div className="device-page">{devicePanel}
          {scan?.installed && <section className="block identity-panel"><header><h2><Fingerprint size={16} /> Identificação do equipamento</h2><span className="tag green"><i />Build reconhecido</span></header><dl><dt>Produto</dt><dd>{scan.installed.productName}</dd><dt>Chip / revisão de hardware</dt><dd>{scan.evidence.chip} / {scan.installed.hardware}</dd><dt>Versão no catálogo</dt><dd>v{scan.installed.version}</dd><dt>Versão interna do build</dt><dd>{scan.evidence.descriptor?.version}</dd><dt>SHA-256 do ELF</dt><dd className="mono break">{scan.evidence.descriptor?.elfSha256}</dd></dl></section>}
          <section className="block console-panel"><header><h2><Terminal size={16} /> Console do dispositivo</h2><button className="link" onClick={() => setLogs([])}>Limpar</button></header><pre ref={consoleRef}>{logs.length ? logs.join('\n') : 'Aguardando uma conexão USB.\nO scan apenas lê a identificação da aplicação.'}</pre></section>
          <div className="note"><CircleHelp size={17} /><p>O scan automático lê aplicações ESP-IDF em ESP32 com tabela padrão e uma partição de aplicação. Builds desconhecidos, múltiplas partições OTA e chips protegidos não recebem uma atualização automática. AVR e J-Link continuam disponíveis no repositório para uso com gravador externo.</p></div></div>}
        {view === 'admin' && manager && <Suspense fallback={<div className="skeleton-card" />}><AdminView tab={adminTab} onTab={tab => go('admin', tab)} me={me} releases={releases} events={events} folder={folder} fresh={fresh} busy={busy} usersTick={events[0]?.id ?? 0} notify={notify} onError={setError}
          onApprove={approveEngineering} onChannel={changeChannel} onWithdraw={release => setConfirm({ kind: 'withdraw', release })} onDelete={release => setConfirm({ kind: 'delete', release })} onScan={scanFolder} onRefreshEvents={() => { void quietRefresh(); }} onFolderChanged={state => { setFolder(state); void quietRefresh(); }} /></Suspense>}
        <footer className="page-footer"><span>© {new Date().getFullYear()} Premium Tecnologia</span><span>Firmware Cloud v1.1.1</span></footer>
      </main>
    </div>
    {notice && <div role="status" className={`toast ${notice.tone}`}>{notice.tone === 'warn' ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}<span>{notice.text}</span><button aria-label="Fechar aviso" onClick={() => setNotice(null)}><X size={15} /></button></div>}
    {modal === 'upload' && manager && <Suspense fallback={null}><UploadModal products={products} onClose={() => setModal(null)} onPublished={async release => { setModal(null); await refresh(); markFresh([release.id]); notify(`${shortName(release.productName)} v${release.version} salva em FIRMWARE/${release.folder ?? ''} e enviada para a fila de engenharia.`); }} /></Suspense>}
    {modal === 'guide' && <Modal title="Da versão ao equipamento" subtitle="Um fluxo simples, com decisões verificáveis." onClose={() => setModal(null)}><ol className="guide-steps">{[{ icon: FolderSync, title: 'Coloque o pacote na pasta FIRMWARE', text: 'Na administração, publique pelo botão (ele grava na pasta) ou copie uma subpasta com ploader.json. A plataforma detecta em segundos e não aceita duas versões iguais.' }, { icon: Usb, title: 'Conecte pelo USB', text: 'No Chrome ou Edge, escolha a porta do ESP32. A placa reinicia para leitura dos metadados. O SHA-256 do build identifica o pacote já cadastrado.' }, { icon: ShieldCheck, title: 'Atualize com compatibilidade', text: 'Somente builds reconhecidos recebem ofertas da mesma família e revisão de hardware. O navegador verifica os arquivos e a memória após a gravação.' }].map(step => <li key={step.title}><span><step.icon size={18} /></span><section><h3>{step.title}</h3><p>{step.text}</p></section></li>)}</ol><div className="note"><CircleHelp size={17} /><p>Sem uma versão cadastrada ou um protocolo de identificação, não há como deduzir com segurança o firmware de qualquer equipamento USB. J-Link e AVR exigem fluxo específico de leitura e gravação.</p></div></Modal>}
    {detailProduct && <Modal title={shortName(detailProduct.name)} subtitle={`${platformName(detailProduct.platform)} · ${detailProduct.chip} · ${detailProduct.releases.length} versão(ões)`} onClose={() => setDetail(null)} wide><div className="release-list">{detailProduct.releases.map((release, index) => <article key={release.id} className={`release-item ${fresh.has(release.id) ? 'fresh' : ''} ${release.status === 'withdrawn' ? 'dim' : ''}`}><div className="release-header"><div><span className="release-version mono">v{release.version}</span><StatusTag release={release} />{index === detailProduct.releases.findIndex(item => item.status === 'published' && item.channel === 'stable') && release.status === 'published' && <span className="tag green"><i />Mais recente</span>}{fresh.has(release.id) && <em className="new-badge">novo</em>}<span className="hardware-tag">HW {release.hardware}</span></div><small title={dateTime(release.createdAt)}>{relativeDate(release.createdAt)} · {timeAgo(release.createdAt, now)}</small></div><p className="release-notes">{release.notes || 'Sem notas desta versão.'}</p>{release.embedded && <div className="build-info"><Fingerprint size={14} /><span>Build interno: {release.embedded.version} · {release.embedded.project}</span></div>}<div className="artifact-list">{release.artifacts.map(artifact => <div key={artifact.name}><FileCode2 size={15} /><div><strong>{artifact.name}</strong><small className="mono">SHA-256 {artifact.sha256.slice(0, 18)}…</small></div><span className="mono">{bytes(artifact.size)}</span><button className="icon-button" title="Copiar SHA-256 completo" aria-label={`Copiar SHA-256 de ${artifact.name}`} onClick={async () => notify((await copyText(artifact.sha256)) ? 'SHA-256 copiado.' : 'Não foi possível copiar.')}><Copy size={15} /></button><button className="icon-button" title={`Baixar ${artifact.name}`} aria-label={`Baixar ${artifact.name}`} disabled={release.status !== 'published'} onClick={() => saveFile(release, artifact.key, artifact.name)}><ArrowDownToLine size={16} /></button></div>)}</div>{release.status === 'published' && (() => { const state = flashState(release); return <div className="release-flash"><button className="btn accent" disabled={!state.ok || busy} onClick={() => startFlash(release)}><Usb size={15} /> {state.label}</button>{!state.ok && <small>{state.reason}</small>}</div>; })()}</article>)}</div>
      <div className="detail-footer"><LockKeyhole size={14} /><span>{manager ? 'Publicar, promover, retirar e excluir versões é feito na área administrativa.' : 'Publicar, promover, retirar e excluir versões é feito por Administrador ou Gerente.'}</span>{manager && <button className="link" onClick={() => { setDetail(null); go('admin', 'versions'); }}>Abrir Gestão de firmwares <ArrowUpRight size={13} /></button>}</div></Modal>}
    {confirm?.kind === 'delete' && <ConfirmModal title="Excluir versão" subtitle={`${confirm.release.productName} · v${confirm.release.version} · HW ${confirm.release.hardware}`} confirmLabel="Excluir definitivamente" confirmText={`v${confirm.release.version}`} onClose={() => setConfirm(null)} onConfirm={() => deleteRelease(confirm.release)}><strong>Esta versão sai do catálogo e deixa de existir para download e gravação.</strong><p>O pacote da pasta FIRMWARE é movido para a <span className="mono">.lixeira</span> do servidor (fora da pasta monitorada) e o número da versão fica livre para uma nova publicação. O histórico de atividade é preservado.</p></ConfirmModal>}
    {confirm?.kind === 'withdraw' && <ConfirmModal title="Retirar versão" subtitle={`${confirm.release.productName} · v${confirm.release.version} · HW ${confirm.release.hardware}`} confirmLabel="Retirar versão" onClose={() => setConfirm(null)} onConfirm={() => withdraw(confirm.release)}><strong>A versão deixará de ser oferecida e seus downloads serão bloqueados.</strong><p>O registro e os arquivos permanecem no catálogo e a pasta FIRMWARE não é alterada. Para remover de vez, use Excluir.</p></ConfirmModal>}
    {flashTarget && <Suspense fallback={null}><FlashDialog release={flashTarget} options={criticalReleases.filter(item => item.productId === flashTarget.productId && item.platform === 'esp')} onSelect={setFlashTarget} session={session} scan={scan} busy={busy} recover={canRecoverHorimeter(scan, flashTarget)} onConnect={connect} onDisconnect={disconnectUsb} onClose={() => setFlashTarget(null)} onFlash={async release => { if (await flashCriticalPackage(release)) setFlashTarget(null); }} /></Suspense>}
    {avrTarget && <Suspense fallback={null}><AvrModal release={avrTarget} onClose={() => setAvrTarget(null)} onSuccess={async () => { setAvrTarget(null); notify(`Firmware ${avrTarget.productName} v${avrTarget.version} gravado e verificado no Arduino.`); await refresh(); }} /></Suspense>}
    {jlinkTarget && <Suspense fallback={null}><JlinkModal release={jlinkTarget} onClose={() => setJlinkTarget(null)} onSuccess={async () => { setJlinkTarget(null); notify('Firmware LPC11XXX gravado, verificado e resetado pelo J-Link.'); await refresh(); }} /></Suspense>}
    {flashTitle && <Suspense fallback={null}><FlashProgressModal title={flashTitle} progress={progress} /></Suspense>}
  </div>;
}

function SyncLine({ sync, live, now, onOpen }: { sync: SyncSummary | null; live: 'connecting' | 'online' | 'offline'; now: number; onOpen?: () => void }) {
  const problems = (sync?.conflicts ?? 0) + (sync?.invalid ?? 0);
  const body = <>
    <span className="sync-icon"><FolderSync size={16} /></span>
    <div><strong>{problems ? `Pasta FIRMWARE com ${problems} problema(s)` : 'Pasta FIRMWARE sincronizada'}</strong><small>{sync ? `${sync.packages} pacote(s) · ${sync.waiting ? `${sync.waiting} em cópia · ` : ''}varredura ${timeAgo(sync.lastScan, now)}` : 'Lendo a pasta…'}{problems ? ' · versões repetidas ou pacotes inválidos precisam de revisão' : ''}</small></div>
    <span className={`status-pill ${live === 'online' ? '' : 'amber'}`}><span className="live-dot" />{live === 'online' ? 'Monitorando em tempo real' : 'Reconectando'}</span>{onOpen && <ChevronRight size={16} />}
  </>;
  return onOpen ? <button className={`sync-line ${problems ? 'bad' : ''}`} onClick={onOpen} aria-label="Abrir a pasta FIRMWARE na administração">{body}</button> : <div className={`sync-line ${problems ? 'bad' : ''}`}>{body}</div>;
}
function Metric({ label, value, detail, tone, loading, onClick }: { label: string; value: number | string; detail: string; tone?: 'amber'; loading?: boolean; onClick?: () => void }) {
  const body = <><dt>{label}</dt><dd>{loading ? <span className="skeleton-line" /> : value}</dd><small>{detail}</small></>;
  return onClick ? <button className={`metric clickable ${tone ?? ''}`} onClick={onClick}>{body}</button> : <div className={`metric ${tone ?? ''}`}>{body}</div>;
}
function ProductRow({ product, onClick, isNew }: { product: Product; onClick: () => void; isNew: boolean }) {
  const latest = latestOf(product); const pending = product.releases.filter(release => release.status === 'pending').length;
  return <button className={`product-row ${isNew ? 'fresh' : ''}`} onClick={onClick}><span className="plat" data-p={product.platform}>{platformCode(product.platform)}</span><div><strong>{shortName(product.name)}{isNew && <em className="new-badge">novo</em>}</strong><small>{product.chip.toUpperCase()} · {product.releases.length} versão(ões){pending > 0 && <> · <b className="pending-text">{pending} em análise</b></>}</small></div><span className="version-pill mono">{latest ? `v${latest.version}` : 'em análise'}</span><ChevronRight size={15} aria-hidden="true" /></button>;
}
function DeviceStrip({ session, scan, busy, onConnect, onDisconnect }: { session: UsbSession | null; scan: ScanResult | null; busy: boolean; onConnect: () => void; onDisconnect: () => void }) {
  const text = !session ? 'Nenhum ESP32 conectado. Conecte para gravar direto dos cartões.' : scan?.installed ? `${shortName(scan.installed.productName)} v${scan.installed.version} identificado` : 'Dispositivo conectado, build não reconhecido';
  return <div className={`device-strip ${session ? 'on' : ''}`}><span className="device-strip-icon"><Usb size={17} /></span><div><strong>{session ? 'Dispositivo USB conectado' : 'Dispositivo USB'}</strong><small>{text}</small></div><div className="device-strip-actions"><button className="btn secondary small" disabled={busy || !serialAvailable()} onClick={onConnect}>{busy ? <LoaderCircle className="spin" size={14} /> : <Usb size={14} />}{session ? 'Ler novamente' : 'Conectar ESP32'}</button>{session && <button className="btn secondary small" disabled={busy} onClick={onDisconnect}><PlugZap size={14} /> Desconectar</button>}</div></div>;
}
function ProductCard({ product, onClick, isNew, now, flash, busy, onFlash, onApprove }: { product: Product; onClick: () => void; isNew: boolean; now: number; flash: Release | null; busy: boolean; onFlash: (release: Release) => void; onApprove?: () => void }) {
  const needsApproval = !flash && product.releases.some(release => release.status !== 'withdrawn' && !release.engineeringApproval);
  const latest = latestOf(product);
  const stable = product.releases.find(release => release.status === 'published' && release.channel === 'stable');
  const beta = product.releases.find(release => release.status === 'published' && release.channel === 'beta');
  const pending = product.releases.filter(release => release.status === 'pending').length;
  const how = product.platform === 'esp' ? 'USB · ESP32' : product.platform === 'avr' ? 'USB · Arduino' : 'J-Link · LPC';
  return <article className={`product-card ${isNew ? 'fresh' : ''}`}>
    <button className="card-main" onClick={onClick} aria-label={`Ver versões de ${shortName(product.name)}`}>
      <span className="pc-name"><span className="plat" data-p={product.platform}>{platformCode(product.platform)}</span><span><strong>{shortName(product.name)}{isNew && <em className="new-badge">novo</em>}</strong><small>{product.chip.toUpperCase()} · {platformName(product.platform)}</small></span></span>
      <span className="pc-status">{stable && <span className="tag green"><i />Estável v{stable.version}</span>}{beta && <span className="tag blue"><i />Beta v{beta.version}</span>}{pending > 0 && <span className="tag amber"><i />{pending} em análise</span>}{!stable && !beta && !pending && <span className="tag red"><i />Sem versão ativa</span>}</span>
      <span className="pc-count"><span className="mono">{latest ? `v${latest.version}` : '—'}</span><small>{product.releases.length} versão(ões) · {timeAgo(lastActivity(product), now)}</small></span>
    </button>
    <div className="card-actions">{flash ? <button className="btn accent small" disabled={busy} title={`Gravar v${flash.version} (${how})`} onClick={() => onFlash(flash)}><Zap size={14} /> Gravar v{flash.version}</button>
      : needsApproval && onApprove ? <button className="btn secondary small" title="A gravação só é liberada para versões aprovadas pela engenharia" onClick={onApprove}><ShieldCheck size={14} /> Aprovar para gravar</button>
      : needsApproval ? <button className="btn accent small" disabled title="Aguardando aprovação da engenharia"><Zap size={14} /> Em validação</button>
      : <button className="btn accent small" disabled title="Nenhuma versão disponível para gravação"><Zap size={14} /> Sem versão</button>}
      <button className="btn secondary small" onClick={onClick}>Versões <ChevronRight size={14} /></button></div>
  </article>;
}
