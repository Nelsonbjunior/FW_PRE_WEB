import { useEffect, useMemo, useState } from 'react';
import { Ban, Check, CheckCircle2, Circle, Copy, Eye, EyeOff, KeyRound, LoaderCircle, Lock, Pencil, Search, Trash2, UserPlus } from 'lucide-react';
import { api } from './api.ts';
import { ConfirmModal, Modal, copyText, dateTime, errorMessage, timeAgo, useNow } from './ui.tsx';
import { documentKind, formatDocument, normalizeDocument, normalizeUsername, passwordChecks, passwordStrong, roleLabel, roleSummary, roles, usernamePattern } from '../shared/users.ts';
import type { Role, UserInfo } from '../shared/users.ts';
import type { Me } from './shell.tsx';

/** Senha aleatória que cumpre todas as regras (crypto.getRandomValues). */
function generatePassword(): string {
  const sets = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!@#$%&*?+-='];
  const all = sets.join('');
  const pick = (chars: string) => chars[crypto.getRandomValues(new Uint32Array(1))[0] % chars.length];
  const chars = [...sets.map(pick), ...Array.from({ length: 12 }, () => pick(all))];
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

const matrix: { label: string; values: Record<Role, boolean> }[] = [
  { label: 'Consultar, baixar e gravar firmwares', values: { administrador: true, gerente: true, tecnico: true, cliente: true } },
  { label: 'Área administrativa (versões, pasta, atividade)', values: { administrador: true, gerente: true, tecnico: false, cliente: false } },
  { label: 'Criar técnicos e clientes', values: { administrador: true, gerente: true, tecnico: false, cliente: false } },
  { label: 'Editar, bloquear e excluir usuários', values: { administrador: true, gerente: false, tecnico: false, cliente: false } },
];

function UserModal({ me, target, onClose, onSaved }: { me: Me; target: UserInfo | null; onClose: () => void; onSaved: (user: UserInfo, created: boolean, password?: string) => void }) {
  const editing = !!target;
  const allowed = me.role === 'administrador' ? roles : roles.filter(role => role === 'tecnico' || role === 'cliente');
  const [username, setUsername] = useState(target?.username ?? ''); const [name, setName] = useState(target?.name ?? '');
  const [document, setDocument] = useState(target?.document ? formatDocument(target.document) : ''); const [role, setRole] = useState<Role>(target?.role ?? 'cliente');
  const [password, setPassword] = useState(''); const [show, setShow] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const doc = normalizeDocument(document); const kind = doc ? documentKind(doc) : null;
  const user = normalizeUsername(username);
  const checks = passwordChecks(password, editing ? target!.username : user);
  const passwordOk = password === '' ? editing : passwordStrong(password, editing ? target!.username : user);
  const docOk = editing && !doc ? true : kind !== null;
  const userOk = editing || usernamePattern.test(user);
  const ready = userOk && name.trim().length >= 3 && docOk && passwordOk;
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); if (!ready) return; setBusy(true); setError('');
    try {
      if (editing) {
        const body: Record<string, string> = { name: name.trim(), role };
        if (doc) body.document = doc;
        if (password) body.password = password;
        const result = await api<{ user: UserInfo }>(`/users/${target!.id}`, { method: 'PATCH', body: JSON.stringify(body) });
        onSaved(result.user, false, password || undefined);
      } else {
        const result = await api<{ user: UserInfo }>('/users', { method: 'POST', body: JSON.stringify({ username: user, name: name.trim(), document: doc, role, password }) });
        onSaved(result.user, true, password);
      }
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return <Modal title={editing ? 'Editar perfil do usuário' : 'Novo usuário'} subtitle={editing ? `${target!.name} · @${target!.username}` : 'Todos os campos são obrigatórios.'} onClose={() => { if (!busy) onClose(); }} wide>
    <form className="user-form" onSubmit={submit} autoComplete="off">
      <div className="form-grid">
        <label>Usuário<input value={username} onChange={e => setUsername(e.target.value)} disabled={busy || editing} maxLength={40} spellCheck={false} autoCapitalize="none" placeholder="ex.: maria.silva" required />
          {!editing && username && !usernamePattern.test(user) && <small className="field-bad">3 a 40 caracteres: letras, números, ponto, hífen ou sublinhado.</small>}</label>
        <label>Nome do usuário<input value={name} onChange={e => setName(e.target.value)} disabled={busy} maxLength={120} placeholder="Nome completo" required /></label>
      </div>
      <label>CPF / CNPJ <small className="hint">CNPJ pode ter letras (padrão alfanumérico)</small>
        <input className="mono" value={document} onChange={e => setDocument(e.target.value.toUpperCase().replace(/[^0-9A-Z.\-/\s]/g, ''))} onBlur={() => { if (kind) setDocument(formatDocument(doc)); }} disabled={busy} maxLength={24} placeholder={editing && !target?.document ? 'Informe o CPF/CNPJ' : '000.000.000-00 ou 00.AAA.000/0000-00'} required={!editing || !!target?.document ? true : false} />
        {doc && <small className={kind ? 'field-ok' : 'field-bad'}>{kind ? `${kind} válido` : doc.length < 11 ? 'Continue digitando…' : 'Dígitos verificadores não conferem.'}</small>}</label>
      <fieldset className="role-picker"><legend>Perfil</legend>
        {allowed.map(option => <label key={option} className={role === option ? 'on' : ''}><input type="radio" name="role" value={option} checked={role === option} onChange={() => setRole(option)} disabled={busy} /><strong>{roleLabel[option]}</strong><small>{roleSummary[option]}</small></label>)}
      </fieldset>
      <div className="password-block">
        <label>{editing ? 'Nova senha' : 'Senha'} {editing && <small className="hint">deixe em branco para manter a atual</small>}
          <span className="password-field"><input className="mono" type={show ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} disabled={busy} autoComplete="new-password" maxLength={128} required={!editing} />
            <button type="button" className="icon-button" aria-label={show ? 'Ocultar senha' : 'Mostrar senha'} onClick={() => setShow(!show)}>{show ? <EyeOff size={17} /> : <Eye size={17} />}</button></span></label>
        <button type="button" className="btn secondary small" disabled={busy} onClick={() => { setPassword(generatePassword()); setShow(true); }}><KeyRound size={15} /> Gerar senha forte</button>
        <ul className="pw-checks" aria-label="Requisitos da senha">{checks.map(check => <li key={check.id} className={check.ok ? 'ok' : password ? 'bad' : ''}>{check.ok ? <CheckCircle2 size={14} /> : <Circle size={14} />}{check.label}</li>)}</ul>
      </div>
      {error && <div role="alert" className="error-box">{error}</div>}
      <div className="modal-actions"><button type="button" className="btn secondary" disabled={busy} onClick={onClose}>Cancelar</button><button className="btn primary" disabled={busy || !ready}>{busy ? <LoaderCircle className="spin" size={16} /> : editing ? <Check size={16} /> : <UserPlus size={16} />} {editing ? 'Salvar alterações' : 'Criar usuário'}</button></div>
    </form>
  </Modal>;
}

type RoleFilter = 'all' | Role;
export function UsersPanel({ me, tick, notify, onError }: { me: Me; tick: number; notify: (text: string) => void; onError: (text: string) => void }) {
  const [users, setUsers] = useState<UserInfo[] | null>(null); const [query, setQuery] = useState(''); const [filter, setFilter] = useState<RoleFilter>('all');
  const [editor, setEditor] = useState<{ target: UserInfo | null } | null>(null); const [removing, setRemoving] = useState<UserInfo | null>(null);
  const [blocking, setBlocking] = useState<UserInfo | null>(null); const [issued, setIssued] = useState<{ username: string; password: string } | null>(null);
  const [working, setWorking] = useState('');
  const now = useNow(15000);
  const isAdmin = me.role === 'administrador';
  const load = () => api<{ users: UserInfo[] }>('/users').then(result => setUsers(result.users)).catch(e => onError(errorMessage(e)));
  useEffect(() => { void load(); }, [tick]);
  const visible = useMemo(() => (users ?? []).filter(user => (filter === 'all' || user.role === filter) &&
    `${user.name} ${user.username} ${user.document ?? ''} ${formatDocument(user.document)}`.toLowerCase().includes(query.trim().toLowerCase())), [users, filter, query]);
  const count = (role: RoleFilter) => (users ?? []).filter(user => role === 'all' || user.role === role).length;
  const toggleBlock = async (user: UserInfo) => {
    setWorking(user.id);
    try { await api(`/users/${user.id}/block`, { method: 'POST', body: JSON.stringify({ blocked: !user.blocked }) }); await load(); notify(`${user.name} ${user.blocked ? 'desbloqueado' : 'bloqueado'}.`); }
    catch (e) { onError(errorMessage(e)); } finally { setWorking(''); setBlocking(null); }
  };
  return <section className="users">
    <div className="toolbar">
      <label className="search-input"><Search size={16} /><input placeholder="Buscar por nome, usuário ou CPF/CNPJ…" value={query} onChange={e => setQuery(e.target.value)} aria-label="Buscar usuários" /></label>
      <div className="segmented" role="group" aria-label="Filtrar por perfil">{([['all', 'Todos'], ...roles.map(role => [role, roleLabel[role]])] as [RoleFilter, string][]).map(([id, label]) =>
        <button key={id} className={filter === id ? 'active' : ''} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}<small>{count(id)}</small></button>)}</div>
      <button className="btn primary" onClick={() => setEditor({ target: null })}><UserPlus size={16} /> Novo usuário</button>
    </div>
    <div className="table users-table" role="table" aria-label="Usuários">
      <div className="trow thead" role="row"><span>Usuário</span><span>CPF / CNPJ</span><span>Perfil</span><span>Situação</span><span>Último acesso</span><span>Ações</span></div>
      {users === null && [0, 1, 2].map(i => <div key={i} className="trow"><span className="skeleton-line" /></div>)}
      {visible.map(user => <div key={user.id} role="row" className={`trow ${user.blocked ? 'dim' : ''}`}>
        <div className="cell-main"><strong>{user.name}{user.id === me.id && <em className="you">você</em>}</strong><small className="mono">@{user.username}</small></div>
        <span className="mono doc-cell">{formatDocument(user.document)}</span>
        <span className="role-cell"><i className={`role-mark ${user.role}`} />{roleLabel[user.role]}</span>
        <span className={`state ${user.blocked ? 'blocked' : 'active'}`}>{user.blocked ? <><Ban size={13} /> Bloqueado</> : <><i className="dot" /> Ativo</>}</span>
        <span className="muted-cell" title={user.lastLogin ? dateTime(user.lastLogin) : ''}>{user.lastLogin ? timeAgo(user.lastLogin, now) : 'nunca entrou'}</span>
        <div className="row-actions">{isAdmin ? <>
          <button className="btn secondary small" disabled={working === user.id} onClick={() => setEditor({ target: user })} aria-label={`Editar perfil de ${user.name}`}><Pencil size={14} /> Editar perfil</button>
          <button className="btn secondary small" disabled={working === user.id || user.id === me.id} onClick={() => user.blocked ? void toggleBlock(user) : setBlocking(user)} aria-label={`${user.blocked ? 'Desbloquear' : 'Bloquear'} ${user.name}`}>{working === user.id ? <LoaderCircle className="spin" size={14} /> : user.blocked ? <Check size={14} /> : <Ban size={14} />} {user.blocked ? 'Desbloquear' : 'Bloquear'}</button>
          <button className="btn danger-outline small" disabled={working === user.id || user.id === me.id} onClick={() => setRemoving(user)} aria-label={`Excluir ${user.name}`}><Trash2 size={14} /> Excluir</button></>
          : <span className="locked"><Lock size={13} /> Somente administradores</span>}</div>
      </div>)}
      {users !== null && !visible.length && <div className="empty"><strong>Nenhum usuário encontrado</strong><p>Ajuste a busca ou o filtro de perfil.</p></div>}
    </div>
    <section className="perm-matrix" aria-label="Permissões por perfil">
      <h3>Permissões por perfil</h3>
      <div className="table matrix" role="table"><div className="mrow mhead" role="row"><span /> {roles.map(role => <span key={role}>{roleLabel[role]}</span>)}</div>
        {matrix.map(row => <div key={row.label} className="mrow" role="row"><span>{row.label}</span>{roles.map(role => <span key={role} className={row.values[role] ? 'yes' : 'no'}>{row.values[role] ? <><Check size={15} /><i className="sr">Sim</i></> : <><i aria-hidden="true">—</i><i className="sr">Não</i></>}</span>)}</div>)}
      </div>
    </section>
    {editor && <UserModal me={me} target={editor.target} onClose={() => setEditor(null)} onSaved={(user, created, password) => { setEditor(null); void load(); notify(created ? `Usuário ${user.username} criado.` : `Perfil de ${user.name} atualizado.`); if (password && (created || password)) setIssued({ username: user.username, password }); }} />}
    {blocking && <ConfirmModal title="Bloquear usuário" subtitle={`${blocking.name} · @${blocking.username}`} confirmLabel="Bloquear acesso" icon={<Ban size={16} />} onClose={() => setBlocking(null)} onConfirm={() => toggleBlock(blocking)}><strong>O acesso será encerrado agora.</strong><p>As sessões abertas caem imediatamente e novos logins são recusados até o desbloqueio. O cadastro e o histórico permanecem.</p></ConfirmModal>}
    {removing && <ConfirmModal title="Excluir usuário" subtitle={`${removing.name} · @${removing.username}`} confirmLabel="Excluir definitivamente" confirmText={removing.username} onClose={() => setRemoving(null)}
      onConfirm={async () => { await api(`/users/${removing.id}`, { method: 'DELETE' }); await load(); setRemoving(null); notify(`${removing.name} excluído.`); }}><strong>O cadastro sai da plataforma e não pode ser recuperado.</strong><p>As sessões abertas são encerradas. Os registros de atividade feitos por este usuário são preservados.</p></ConfirmModal>}
    {issued && <Modal title="Senha definida" subtitle={`@${issued.username}`} onClose={() => setIssued(null)}><div className="issued"><p>Copie agora e entregue por um canal seguro. Por segurança, ela não será exibida novamente.</p>
      <div className="issued-box"><code className="mono">{issued.password}</code><button className="btn secondary small" onClick={async () => notify((await copyText(issued.password)) ? 'Senha copiada.' : 'Não foi possível copiar.')}><Copy size={14} /> Copiar</button></div>
      <div className="modal-actions"><button className="btn primary" onClick={() => setIssued(null)}>Concluir</button></div></div></Modal>}
  </section>;
}
