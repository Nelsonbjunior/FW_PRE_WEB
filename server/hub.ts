import type { ServerResponse } from 'node:http';

export type LivePayload = {
  reason: string;
  imported?: { productName: string; version: string; path: string }[];
  problems?: { path: string; message: string; status: string }[];
};

/** Canal Server-Sent Events: avisa todas as telas abertas que o catálogo mudou. */
export class Hub {
  revision = 0;
  // Cada cliente guarda se o usuário é gerente/administrador: só eles recebem detalhes de sincronização de pasta.
  private clients = new Map<ServerResponse, boolean>();
  private heartbeat: NodeJS.Timeout;
  constructor() {
    this.heartbeat = setInterval(() => this.broadcast(': ping\n\n'), 15_000);
    this.heartbeat.unref();
  }
  get size(): number { return this.clients.size; }
  add(response: ServerResponse, manager = false): void {
    this.clients.set(response, manager);
    response.on('close', () => this.clients.delete(response));
    response.write(`event: hello\ndata: ${JSON.stringify({ revision: this.revision })}\n\n`);
  }
  publish(payload: LivePayload): void {
    this.revision++;
    const at = new Date().toISOString();
    const full = `event: catalog\ndata: ${JSON.stringify({ ...payload, revision: this.revision, at })}\n\n`;
    // Caminhos de pasta e mensagens de conflito/erro são da área administrativa; técnicos e clientes só recebem o sinal de atualização.
    const sensitive = (payload.imported?.length ?? 0) > 0 || (payload.problems?.length ?? 0) > 0;
    const lean = sensitive ? `event: catalog\ndata: ${JSON.stringify({ reason: payload.reason, revision: this.revision, at })}\n\n` : full;
    for (const [client, manager] of this.clients) {
      try { client.write(manager ? full : lean); } catch { this.clients.delete(client); }
    }
  }
  private broadcast(text: string): void {
    for (const client of this.clients.keys()) {
      try { client.write(text); } catch { this.clients.delete(client); }
    }
  }
  close(): void {
    clearInterval(this.heartbeat);
    for (const client of this.clients.keys()) { try { client.end(); } catch { /* conexão já encerrada */ } }
    this.clients.clear();
  }
}
