import { useState } from 'react';
import { ArrowRight, Cpu, Eye, EyeOff, FolderOpen, LayoutDashboard, LoaderCircle, LockKeyhole, LogOut, PanelLeftClose, PanelLeftOpen, Settings2, ShieldCheck, TriangleAlert, Usb, X } from 'lucide-react';
import { api } from './api.ts';
import { brandUrl, useBrandVersion, useDarkLogo } from './brand.ts';
import { CircuitArt } from './circuit.tsx';
import { errorMessage } from './ui.tsx';
import { roleLabel } from '../shared/users.ts';
import type { Role } from '../shared/users.ts';

export type Me = { id: string; username: string; name: string; role: Role };
/** Aceita a resposta do servidor antigo ({username, role:'admin'}) até que ele seja reiniciado. */
export const toMe = (raw: Partial<Me> & { username: string }): Me => ({ id: raw.id ?? raw.username, username: raw.username, name: raw.name ?? raw.username,
  role: (['administrador', 'gerente', 'tecnico', 'cliente'] as string[]).includes(String(raw.role)) ? raw.role as Role : 'administrador' });
export type NavId = 'overview' | 'repository' | 'device' | 'admin';

/** Marca: logo da Premium (editável na administração). Em fundo escuro usa a versão recolorida, sem placa branca. */
export function Brand({ compact = false, plain = false, onDark = false }: { compact?: boolean; plain?: boolean; onDark?: boolean }) {
  const version = useBrandVersion(); const dark = useDarkLogo();
  if (onDark) return <div className={`brand ondark ${compact ? 'compact' : ''}`}><img src={compact ? brandUrl('icon', version) : dark} alt="Premium Tecnologia" /></div>;
  return <div className={`brand ${plain ? 'plain' : ''}`}><span className={`brand-plate ${compact ? 'square' : ''}`}><img src={brandUrl(compact ? 'icon' : 'logo', version)} alt="Premium Tecnologia" /></span></div>;
}

export function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [username, setUsername] = useState(''); const [password, setPassword] = useState('');
  const [show, setShow] = useState(false); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [caps, setCaps] = useState(false);
  return <main className="login">
    <section className="login-side">
      <CircuitArt />
      <div className="login-side-top"><Brand onDark /></div>
      <div className="login-side-bottom">
        <span className="login-kicker"><span className="live-dot" /> Firmware Cloud</span>
        <p className="login-statement">Cada versão rastreada, do repositório ao equipamento.</p>
        <ul className="login-points"><li><ShieldCheck size={15} /> Integridade SHA-256 antes de gravar</li><li><Usb size={15} /> Gravação direta por USB e J-Link</li><li><Cpu size={15} /> Aprovação da engenharia por versão</li></ul>
      </div>
    </section>
    <section className="login-form-wrap">
      <form className="login-form" onSubmit={async event => {
        event.preventDefault(); setBusy(true); setError('');
        try { onLogin(toMe(await api<Me>('/login', { method: 'POST', body: JSON.stringify({ username, password }) }))); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
      }}>
        <div className="login-logo"><Brand plain /></div>
        <div className="login-heading"><h1>Entrar</h1><p className="lead">Acesse a central de firmwares da Premium.</p></div>
        <label>Usuário<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus value={username} onChange={e => setUsername(e.target.value)} required /></label>
        <label>Senha<span className="password-field"><input name="password" type={show ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)}
          onKeyUp={event => setCaps(event.getModifierState('CapsLock'))} onBlur={() => setCaps(false)} required />
          <button type="button" className="icon-button" aria-label={show ? 'Ocultar senha' : 'Mostrar senha'} onClick={() => setShow(!show)}>{show ? <EyeOff size={17} /> : <Eye size={17} />}</button></span>
          {caps && <small className="caps-warning"><TriangleAlert size={13} /> Caps Lock está ativado.</small>}</label>
        {error && <div role="alert" className="error-box">{error}</div>}
        <button className="btn primary full" disabled={busy}>{busy ? <LoaderCircle className="spin" size={17} /> : null} Entrar na plataforma <ArrowRight size={16} /></button>
        <small className="login-foot"><LockKeyhole size={13} /> Acesso restrito. Cada entrada fica registrada no histórico da plataforma.</small>
      </form>
      <footer className="login-legal">© {new Date().getFullYear()} Premium Tecnologia</footer>
    </section>
  </main>;
}

const iconFor = { overview: LayoutDashboard, repository: FolderOpen, device: Usb, admin: Settings2 } as const;
export type NavItem = { id: NavId; label: string; count?: number; alert?: boolean };

/** Menu lateral retrátil: expandido, recolhido em trilho de ícones (desktop) ou gaveta (celular). */
export function Sidebar({ items, view, onNavigate, collapsed, onToggle, drawer, onCloseDrawer, me, onLogout, live }: {
  items: NavItem[]; view: NavId; onNavigate: (id: NavId) => void; collapsed: boolean; onToggle: () => void; drawer: boolean; onCloseDrawer: () => void;
  me: Me; onLogout: () => void; live: 'connecting' | 'online' | 'offline';
}) {
  const initials = me.name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || 'U';
  const group = (title: string, list: NavItem[]) => list.length > 0 && <div className="nav-group"><span className="nav-title">{title}</span>{list.map(item => {
    const Icon = iconFor[item.id];
    return <button key={item.id} className={view === item.id ? 'active' : ''} aria-current={view === item.id ? 'page' : undefined} aria-label={item.count ? `${item.label} ${item.count}` : item.label} data-tip={item.label} onClick={() => onNavigate(item.id)}>
      <Icon size={18} strokeWidth={1.8} /><span className="nav-label">{item.label}</span>
      {item.count !== undefined && item.count > 0 && <small className={`nav-count ${item.alert ? 'alert' : ''}`}>{item.count}</small>}
    </button>;
  })}</div>;
  return <>
    <aside className={`sidebar ${collapsed ? 'collapsed' : ''} ${drawer ? 'open' : ''}`} aria-label="Menu principal">
      <div className="side-head">
        <Brand onDark compact={collapsed && !drawer} />
        <button className="icon-button side-toggle" onClick={onToggle} aria-expanded={!collapsed} aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'} title={collapsed ? 'Expandir menu' : 'Recolher menu'}>{collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button>
        <button className="icon-button side-close" onClick={onCloseDrawer} aria-label="Fechar menu"><X size={19} /></button>
      </div>
      <nav>{group('Plataforma', items.filter(item => item.id !== 'admin'))}{group('Administração', items.filter(item => item.id === 'admin'))}</nav>
      <div className="side-foot">
        <div className={`live-line live-${live}`} title="Atualização em tempo real do catálogo e da pasta FIRMWARE"><span className="live-dot" /><span className="nav-label">{live === 'online' ? 'Tempo real' : live === 'connecting' ? 'Conectando…' : 'Sem tempo real'}</span></div>
        <div className="me">
          <span className="me-avatar" aria-hidden="true">{initials}</span>
          <div className="me-text nav-label"><strong>{me.name}</strong><small>{roleLabel[me.role]}</small></div>
          <button className="icon-button" onClick={onLogout} aria-label="Sair" title="Sair"><LogOut size={17} /></button>
        </div>
      </div>
    </aside>
    {drawer && <div className="scrim" onClick={onCloseDrawer} />}
  </>;
}
