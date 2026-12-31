import type { Release } from '../shared/types.ts';
import { fixMojibake } from './mojibake.ts';
import { download } from './api.ts';

const bridge = 'http://127.0.0.1:8792';


async function companionRequest<T>(path: string, token?: string, payload?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(bridge + path, {
      method: payload ? 'POST' : 'GET',
      headers: { ...(token ? { 'X-FW-Token': token } : {}), ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      body: payload ? JSON.stringify(payload) : undefined,
    });
  } catch {
    throw new Error('Ponte J-Link indisponível nesta máquina. Execute INICIAR-JLINK.cmd e permita o acesso à rede local no navegador.');
  }
  const result = await response.json() as T & { error?: string; detail?: string };
  if (!response.ok) throw new Error(fixMojibake([result.error, result.detail].filter(Boolean).join('\n\n')));
  return result;
}

export async function checkJlink(token: string) {
  return companionRequest<{ ok: boolean; version?: number; jlink: string | null; probe: string[] }>('/health', token);
}

export async function pairJlink() {
  return companionRequest<{ ok: boolean; version?: number; token: string; jlinkReady: boolean }>('/pair');
}

function base64(bytes: Uint8Array): string {
  let output = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    output += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(output);
}

export async function flashJlink(release: Release, token: string): Promise<void> {
  if (release.platform !== 'jlink' || release.status !== 'published' || !release.engineeringApproval)
    throw new Error('Somente pacotes J-Link publicados e aprovados pela engenharia podem ser gravados.');
  const device = String(release.config.device ?? '');
  const iface = String(release.config.interface ?? 'SWD');
  const speed = Number(release.config.speed ?? 4000);
  if (!/^LPC11[A-Z0-9/]{1,30}$/.test(device) || iface !== 'SWD' || speed < 100 || speed > 4000)
    throw new Error('Configuração LPC11XXX inválida no pacote.');
  const files = [];
  for (const artifact of release.artifacts) {
    const bytes = await download(release.id, artifact.key);
    const hash = await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes).buffer);
    const actual = Array.from(new Uint8Array(hash)).map(byte => byte.toString(16).padStart(2, '0')).join('');
    if (actual !== artifact.sha256.toLowerCase()) throw new Error(`SHA-256 não confere: ${artifact.name}`);
    files.push({ name: artifact.name, sha256: artifact.sha256, address: artifact.address, base64: base64(bytes) });
  }
  await companionRequest('/flash', token, { platform: 'jlink', name: release.productName, version: release.version, device, interface: iface, speed, files });
}
