import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './store.ts';
import type { Role, UserInfo } from '../shared/users.ts';

export type Credentials = { username: string; salt: string; hash: string };
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const hashPassword = (password: string, salt: string) => scryptSync(password, salt, 64).toString('hex');
const COLUMNS = 'id,username,name,document,role,blocked,created AS createdAt,updated AS updatedAt,last_login AS lastLogin';

type Row = Omit<UserInfo, 'blocked'> & { blocked: number };
const toInfo = (row: Row): UserInfo => ({ ...row, blocked: row.blocked === 1 });

export class Auth {
  store: Store;
  constructor(root: string, store: Store) {
    this.store = store;
    store.db.exec(`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, document TEXT UNIQUE,
      role TEXT NOT NULL, blocked INTEGER NOT NULL DEFAULT 0, salt TEXT NOT NULL, hash TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, last_login TEXT)`);
    const columns = store.db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[];
    if (!columns.some(column => column.name === 'user_id')) { store.db.exec('DELETE FROM sessions; ALTER TABLE sessions ADD COLUMN user_id TEXT'); }
    const count = Number((store.db.prepare('SELECT COUNT(*) AS total FROM users').get() as { total: number }).total);
    if (!count) {
      const file = join(root, '.secrets', 'admin.json');
      if (!existsSync(file)) throw new Error('Nenhum usuário cadastrado e .secrets/admin.json ausente. Execute npm run setup.');
      const seed = JSON.parse(readFileSync(file, 'utf8')) as Credentials;
      const now = new Date().toISOString();
      store.db.prepare('INSERT INTO users(id,username,name,document,role,blocked,salt,hash,created,updated) VALUES(?,?,?,?,?,0,?,?,?,?)')
        .run(randomUUID(), seed.username, 'Administrador', null, 'administrador', seed.salt, seed.hash, now, now);
      store.audit('user.seeded', `Administrador inicial (${seed.username}) criado a partir de .secrets/admin.json.`);
    }
  }
  /** Confere usuário e senha. Retorna 'blocked' quando a senha está certa mas o acesso foi bloqueado. */
  verify(username: string, password: string): UserInfo | 'blocked' | null {
    const row = this.store.db.prepare('SELECT id,salt,hash,blocked FROM users WHERE username=?').get(username.trim()) as { id: string; salt: string; hash: string; blocked: number } | undefined;
    const salt = row?.salt ?? 'inexistente';
    const computed = scryptSync(password, salt, 64);
    const expected = Buffer.from(row?.hash ?? '00'.repeat(64), 'hex');
    const same = computed.length === expected.length && timingSafeEqual(computed, expected);
    if (!row || !same) return null;
    if (row.blocked === 1) return 'blocked';
    return this.get(row.id) ?? null;
  }
  login(userId: string): string {
    const token = randomBytes(32).toString('base64url');
    this.store.db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
    this.store.db.prepare('INSERT INTO sessions(hash,expires,user_id) VALUES(?,?,?)').run(tokenHash(token), Date.now() + 8 * 3600_000, userId);
    this.store.db.prepare('UPDATE users SET last_login=? WHERE id=?').run(new Date().toISOString(), userId);
    return token;
  }
  /** Usuário dono da sessão, sempre lido do banco: bloqueio e mudança de perfil valem na próxima requisição. */
  user(token?: string): UserInfo | null {
    if (!token || token.length > 100) return null;
    const row = this.store.db.prepare(`SELECT ${COLUMNS.split(',').map(c => 'u.' + c.trim()).join(',')} FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=? AND s.expires>? AND u.blocked=0`)
      .get(tokenHash(token), Date.now()) as Row | undefined;
    return row ? toInfo(row) : null;
  }
  logout(token?: string): void {
    if (token) this.store.db.prepare('DELETE FROM sessions WHERE hash=?').run(tokenHash(token));
  }
  endSessions(userId: string): void { this.store.db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId); }
  list(): UserInfo[] {
    return (this.store.db.prepare(`SELECT ${COLUMNS} FROM users ORDER BY name COLLATE NOCASE, username`).all() as unknown as Row[]).map(toInfo);
  }
  get(id: string): UserInfo | undefined {
    const row = this.store.db.prepare(`SELECT ${COLUMNS} FROM users WHERE id=?`).get(id) as Row | undefined;
    return row ? toInfo(row) : undefined;
  }
  create(data: { username: string; name: string; document: string; role: Role; password: string }): UserInfo {
    const id = randomUUID(); const salt = randomBytes(16).toString('hex'); const now = new Date().toISOString();
    this.store.db.prepare('INSERT INTO users(id,username,name,document,role,blocked,salt,hash,created,updated) VALUES(?,?,?,?,?,0,?,?,?,?)')
      .run(id, data.username, data.name, data.document, data.role, salt, hashPassword(data.password, salt), now, now);
    return this.get(id)!;
  }
  update(id: string, data: { name?: string; document?: string; role?: Role; password?: string }): UserInfo {
    const now = new Date().toISOString();
    if (data.name !== undefined) this.store.db.prepare('UPDATE users SET name=?,updated=? WHERE id=?').run(data.name, now, id);
    if (data.document !== undefined) this.store.db.prepare('UPDATE users SET document=?,updated=? WHERE id=?').run(data.document, now, id);
    if (data.role !== undefined) this.store.db.prepare('UPDATE users SET role=?,updated=? WHERE id=?').run(data.role, now, id);
    if (data.password !== undefined) {
      const salt = randomBytes(16).toString('hex');
      this.store.db.prepare('UPDATE users SET salt=?,hash=?,updated=? WHERE id=?').run(salt, hashPassword(data.password, salt), now, id);
      this.endSessions(id);
    }
    return this.get(id)!;
  }
  setBlocked(id: string, blocked: boolean): UserInfo {
    this.store.db.prepare('UPDATE users SET blocked=?,updated=? WHERE id=?').run(blocked ? 1 : 0, new Date().toISOString(), id);
    if (blocked) this.endSessions(id);
    return this.get(id)!;
  }
  remove(id: string): void {
    this.endSessions(id);
    this.store.db.prepare('DELETE FROM users WHERE id=?').run(id);
  }
  /** Administradores ativos (para impedir que o sistema fique sem nenhum). */
  activeAdmins(): UserInfo[] { return this.list().filter(user => user.role === 'administrador' && !user.blocked); }
}
