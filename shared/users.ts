// Regras de usuário compartilhadas entre servidor e navegador (sem dependências).
export type Role = 'administrador' | 'gerente' | 'tecnico' | 'cliente';
export type UserInfo = { id: string; username: string; name: string; document: string | null; role: Role; blocked: boolean; createdAt: string; updatedAt: string; lastLogin: string | null };

export const roles: Role[] = ['administrador', 'gerente', 'tecnico', 'cliente'];
export const roleLabel: Record<Role, string> = { administrador: 'Administrador', gerente: 'Gerente', tecnico: 'Técnico', cliente: 'Cliente' };
export const roleSummary: Record<Role, string> = {
  administrador: 'Acesso total, inclusive criar, editar, bloquear e excluir usuários.',
  gerente: 'Acesso total à área administrativa. Cria apenas técnicos e clientes.',
  tecnico: 'Consulta, baixa e grava firmwares. Sem área administrativa.',
  cliente: 'Consulta, baixa e grava firmwares. Sem área administrativa.',
};
/** Perfis com acesso à área administrativa. */
export const isManagerRole = (role: Role | undefined | null): boolean => role === 'administrador' || role === 'gerente';

export const usernamePattern = /^[a-z0-9][a-z0-9._-]{2,39}$/;
export const normalizeUsername = (value: string): string => value.trim().toLowerCase();

/** Remove máscara (. / - e espaços) e coloca em maiúsculas: CPF é numérico; CNPJ pode ser alfanumérico (padrão 2026). */
export const normalizeDocument = (value: string): string => value.replace(/[.\-/\s]/g, '').toUpperCase();

const cpfValid = (digits: string): boolean => {
  if (!/^\d{11}$/.test(digits) || /^(\d)\1{10}$/.test(digits)) return false;
  const calc = (length: number) => {
    let sum = 0;
    for (let index = 0; index < length; index++) sum += Number(digits[index]) * (length + 1 - index);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return calc(9) === Number(digits[9]) && calc(10) === Number(digits[10]);
};

const cnpjValid = (value: string): boolean => {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(value) || /^(.)\1{13}$/.test(value)) return false;
  const code = (char: string) => char.charCodeAt(0) - 48;
  const calc = (length: number) => {
    const weights = length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let index = 0; index < length; index++) sum += code(value[index]) * weights[index];
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return calc(12) === Number(value[12]) && calc(13) === Number(value[13]);
};

/** Retorna 'CPF' | 'CNPJ' quando o documento (já normalizado) é válido; senão null. */
export function documentKind(value: string): 'CPF' | 'CNPJ' | null {
  const doc = normalizeDocument(value);
  if (doc.length === 11) return cpfValid(doc) ? 'CPF' : null;
  if (doc.length === 14) return cnpjValid(doc) ? 'CNPJ' : null;
  return null;
}

export function formatDocument(value: string | null): string {
  if (!value) return '—';
  const doc = normalizeDocument(value);
  if (doc.length === 11) return `${doc.slice(0, 3)}.${doc.slice(3, 6)}.${doc.slice(6, 9)}-${doc.slice(9)}`;
  if (doc.length === 14) return `${doc.slice(0, 2)}.${doc.slice(2, 5)}.${doc.slice(5, 8)}/${doc.slice(8, 12)}-${doc.slice(12)}`;
  return doc;
}

export type PasswordCheck = { id: string; label: string; ok: boolean };
export function passwordChecks(password: string, username = ''): PasswordCheck[] {
  const user = normalizeUsername(username);
  return [
    { id: 'len', label: 'Mínimo de 10 caracteres', ok: password.length >= 10 },
    { id: 'lower', label: 'Letra minúscula', ok: /[a-z]/.test(password) },
    { id: 'upper', label: 'Letra maiúscula', ok: /[A-Z]/.test(password) },
    { id: 'digit', label: 'Número', ok: /\d/.test(password) },
    { id: 'symbol', label: 'Símbolo (!@#$…)', ok: /[^A-Za-z0-9\s]/.test(password) },
    { id: 'plain', label: 'Sem espaços nem o nome de usuário', ok: !/\s/.test(password) && (user.length < 3 || !password.toLowerCase().includes(user)) },
  ];
}
export const passwordStrong = (password: string, username = ''): boolean => password.length <= 128 && passwordChecks(password, username).every(check => check.ok);
