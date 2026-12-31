export const NETWORK_ERROR = 'Sem conexão com a plataforma. A central tenta reconectar automaticamente.';
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** fetch com nova tentativa para leituras (GET) e mensagem clara quando a rede ou o servidor está fora (ex.: reinício). */
async function request(url: string, init: RequestInit, retries: number): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try { return await fetch(url, init); }
    catch { if (attempt >= retries) throw new Error(NETWORK_ERROR); await pause(700 * (attempt + 1)); }
  }
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.method && options.method !== 'GET') headers.set('x-fw-request', '1');
  if (typeof options.body === 'string') headers.set('Content-Type', 'application/json');
  const response = await request('/api' + path, { ...options, headers }, options.method && options.method !== 'GET' ? 0 : 3);
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: 'Falha de comunicação com a plataforma.' })) as { error?: string };
    throw new Error(body.error ?? `Erro HTTP ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export async function download(releaseId: string, key: string): Promise<Uint8Array> {
  const response = await request(`/api/releases/${encodeURIComponent(releaseId)}/files/${encodeURIComponent(key)}`, {}, 2);
  if (!response.ok) throw new Error((await response.json() as { error: string }).error);
  return new Uint8Array(await response.arrayBuffer());
}
