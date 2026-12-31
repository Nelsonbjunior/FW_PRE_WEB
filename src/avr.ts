import type { Release } from '../shared/types.ts';
import { api, download } from './api.ts';

export type AvrBoard = 'nano-old' | 'nano-new' | 'uno';
export type AvrPage = { address: number; bytes: Uint8Array };
const PAGE_SIZE = 128;
const APP_LIMIT = 0x7000; // Preserve every supported ATmega328P bootloader region.
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const hex = (bytes: Uint8Array) => [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');

export function parseIntelHex(source: string): AvrPage[] {
  const memory = new Uint8Array(APP_LIMIT).fill(0xff);
  const written = new Set<number>();
  let base = 0;
  let eof = false;
  for (const [index, raw] of source.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    if (eof) throw new Error(`HEX: dados apos EOF na linha ${index + 1}.`);
    if (!/^:(?:[a-fA-F0-9]{2})+$/.test(line)) throw new Error(`HEX: linha ${index + 1} invalida.`);
    const bytes = Uint8Array.from(line.slice(1).match(/../g)!.map(pair => Number.parseInt(pair, 16)));
    const length = bytes[0];
    if (bytes.length !== length + 5 || bytes.reduce((sum, byte) => sum + byte, 0) % 256 !== 0) throw new Error(`HEX: tamanho ou checksum invalido na linha ${index + 1}.`);
    const offset = bytes[1] * 256 + bytes[2];
    const type = bytes[3];
    if (type === 0) {
      const address = base + offset;
      if (address < 0 || address + length > APP_LIMIT) throw new Error('HEX ultrapassa a area segura de aplicacao do ATmega328P.');
      for (let n = 0; n < length; n++) {
        if (written.has(address + n) && memory[address + n] !== bytes[4 + n]) throw new Error('HEX contem enderecos sobrepostos com dados diferentes.');
        memory[address + n] = bytes[4 + n]; written.add(address + n);
      }
    } else if (type === 1) {
      if (length !== 0) throw new Error('HEX: EOF invalido.');
      eof = true;
    } else if (type === 2 || type === 4) {
      if (length !== 2) throw new Error('HEX: endereco estendido invalido.');
      base = (bytes[4] * 256 + bytes[5]) * (type === 2 ? 16 : 65536);
    } else if (type !== 3 && type !== 5) throw new Error(`HEX: tipo ${type} nao suportado.`);
  }
  if (!eof || !written.size) throw new Error('HEX sem fim ou sem dados de firmware.');
  const pageAddresses = [...new Set([...written].map(address => Math.floor(address / PAGE_SIZE) * PAGE_SIZE))].sort((a, b) => a - b);
  return pageAddresses.map(address => ({ address, bytes: memory.slice(address, address + PAGE_SIZE) }));
}

class Stk500Link {
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private pending: number[] = [];
  private wake: (() => void) | null = null;
  private failed: Error | null = null;
  private closing = false;
  private pumpTask: Promise<void>;
  constructor(port: SerialPort) {
    if (!port.readable || !port.writable) throw new Error('A porta serial nao abriu corretamente.');
    this.writer = port.writable.getWriter();
    this.pumpTask = this.pump(port);
  }
  private async pump(port: SerialPort) {
    let previous: ReadableStream<Uint8Array> | null = null;
    try {
      while (!this.closing) {
        let stream: ReadableStream<Uint8Array> | null = null;
        for (let attempt = 0; attempt < 15 && !this.closing; attempt++) {
          const candidate = port.readable;
          if (candidate && candidate !== previous) { stream = candidate; break; }
          await sleep(30);
        }
        if (this.closing) return;
        if (!stream) throw new Error('Fluxo USB fechado apos o reset; reconecte a porta no navegador.');
        previous = stream;
        this.reader = stream.getReader();
        try {
          while (!this.closing) {
            const { value, done } = await this.reader.read();
            if (done) break;
            this.pending.push(...value);
            this.wake?.();
          }
        } finally {
          this.reader.releaseLock();
          this.reader = null;
        }
      }
    } catch (error) {
      if (!this.closing) {
        this.failed = error instanceof Error ? error : new Error(String(error));
        this.wake?.();
      }
    }
  }
  private async byte(timeoutMs: number): Promise<number> {
    if (!this.pending.length && !this.failed) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { this.wake = null; reject(new Error('Tempo esgotado esperando resposta do bootloader AVR.')); }, timeoutMs);
        this.wake = () => { clearTimeout(timer); this.wake = null; resolve(); };
      });
    }
    if (this.failed) throw this.failed;
    const value = this.pending.shift();
    if (value === undefined) throw new Error('Resposta serial vazia.');
    return value;
  }
  async command(payload: number[] | Uint8Array, count = 0, timeoutMs = 1500): Promise<Uint8Array> {
    await this.writer.write(Uint8Array.from([...payload, 0x20]));
    const start = await this.byte(timeoutMs);
    if (start !== 0x14) throw new Error(`Bootloader AVR respondeu 0x${start.toString(16)}, esperado 0x14.`);
    const response = new Uint8Array(count);
    for (let i = 0; i < count; i++) response[i] = await this.byte(timeoutMs);
    const end = await this.byte(timeoutMs);
    if (end !== 0x10) throw new Error(`Bootloader AVR terminou com 0x${end.toString(16)}, esperado 0x10.`);
    return response;
  }
  async sync(): Promise<void> {
    for (let attempt = 0; attempt < 8; attempt++) {
      this.pending.length = 0;
      try { await this.command([0x30], 0, 350); return; }
      catch (error) { if (this.failed) throw error; await sleep(50); }
    }
    throw new Error('Bootloader STK500v1 nao respondeu. Confira placa, porta e bootloader.');
  }
  async close() {
    this.closing = true;
    await this.reader?.cancel().catch(() => {});
    await this.pumpTask;
    this.writer.releaseLock();
  }
}

async function openBootloader(port: SerialPort, baudRate: number, log: (text: string) => void): Promise<Stk500Link> {
  await port.open({ baudRate, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none', bufferSize: 4096 });
  let link: Stk500Link | null = null;
  try {
    await port.setSignals({ dataTerminalReady: false, requestToSend: false });
    await sleep(100);
    await port.setSignals({ dataTerminalReady: true, requestToSend: false });
    await sleep(50);
    link = new Stk500Link(port);
    log(`Sincronizando STK500v1 a ${baudRate} baud...`);
    await link.sync();
    return link;
  } catch (error) {
    if (link) await link.close();
    await port.close().catch(() => {});
    throw error;
  }
}

export async function flashAvr(release: Release, board: AvrBoard, log: (text: string) => void, progress: (value: number) => void): Promise<void> {
  if (!window.isSecureContext || !('serial' in navigator)) throw new Error('Use Chrome ou Edge em HTTPS para gravar o Arduino.');
  if (release.platform !== 'avr' || release.status !== 'published' || release.channel !== 'stable' ||
      String(release.config.mcu).toLowerCase() !== 'm328p' || String(release.config.programmer).toLowerCase() !== 'stk500' ||
      release.artifacts.length !== 1 || !release.artifacts[0].name.toLowerCase().endsWith('.hex')) throw new Error('Pacote AVR nao e compativel com Uno/Nano ATmega328P.');
  // The chooser must run directly from the button click, before any download await.
  const port = await navigator.serial.requestPort();
  const info = port.getInfo();
  log(info.usbVendorId === undefined ? 'Porta serial escolhida pelo operador.' :
    `Porta USB: VID ${info.usbVendorId.toString(16).padStart(4, '0')} / PID ${(info.usbProductId ?? 0).toString(16).padStart(4, '0')}.`);
  const artifact = release.artifacts[0];
  const data = await download(release.id, artifact.key);
  const digest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(data).buffer)));
  if (digest !== artifact.sha256 || data.length !== artifact.size) throw new Error('HEX corrompido. Nenhuma gravacao iniciada.');
  const pages = parseIntelHex(new TextDecoder().decode(data));
  log(`${pages.length} paginas de ${PAGE_SIZE} bytes; SHA-256 validado.`);
  // Keep network requests outside the short bootloader command window.
  await api('/device-events', { method: 'POST', body: JSON.stringify({ action: 'flash.started', releaseId: release.id, message: 'Arduino AVR: pacote verificado; iniciando STK500v1' }) });
  const speeds = board === 'nano-old' ? [57600, 115200] : [115200, 57600];
  let link: Stk500Link | null = null;
  let lastError: unknown;
  for (const speed of speeds) {
    try { link = await openBootloader(port, speed, log); break; }
    catch (error) { lastError = error; log(`${speed} baud: ${error instanceof Error ? error.message : String(error)}`); }
  }
  if (!link) {
    const message = `Nano/Uno nao sincronizou em 57600 nem 115200 baud. ${lastError instanceof Error ? lastError.message : ''}`;
    await api('/device-events', { method: 'POST', body: JSON.stringify({ action: 'flash.preflight_failed', releaseId: release.id, message: message.slice(0, 400) }) }).catch(() => {});
    throw new Error(message);
  }
  let writeStarted = false;
  try {
    await link.command([0x50]);
    const signature = await link.command([0x75], 3);
    if (hex(signature) !== '1e950f') throw new Error(`Assinatura ${hex(signature)} nao e ATmega328P. Gravacao bloqueada.`);
    log('ATmega328P confirmado pela assinatura 1E 95 0F.');
    writeStarted = true;
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index];
      const word = page.address / 2;
      await link.command([0x55, word & 0xff, word >>> 8]);
      await link.command(Uint8Array.from([0x64, 0, PAGE_SIZE, 0x46, ...page.bytes]), 0, 3000);
      progress(Math.round(((index + 1) / pages.length) * 50));
    }
    log('Escrita concluida. Comparando todas as paginas da flash...');
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index];
      const word = page.address / 2;
      await link.command([0x55, word & 0xff, word >>> 8]);
      const actual = await link.command([0x74, 0, PAGE_SIZE, 0x46], PAGE_SIZE, 3000);
      if (actual.some((byte, offset) => byte !== page.bytes[offset])) throw new Error(`Falha na verificacao da flash na pagina 0x${page.address.toString(16)}.`);
      progress(50 + Math.round(((index + 1) / pages.length) * 50));
    }
    await link.command([0x51]);
    await port.setSignals({ dataTerminalReady: false, requestToSend: false });
    await sleep(80);
    await port.setSignals({ dataTerminalReady: true, requestToSend: true });
    log('Flash verificada e reset do Arduino solicitado.');
    await api('/device-events', { method: 'POST', body: JSON.stringify({ action: 'flash.completed', releaseId: release.id, message: 'AVR: leitura de volta conferida e reset solicitado' }) }).catch(() => {});
  } catch (error) {
    await api('/device-events', { method: 'POST', body: JSON.stringify({ action: writeStarted ? 'flash.failed' : 'flash.preflight_failed', releaseId: release.id, message: error instanceof Error ? error.message.slice(0, 400) : String(error).slice(0, 400) }) }).catch(() => {});
    throw error;
  } finally {
    await link.close();
    await port.close().catch(() => {});
  }
}
