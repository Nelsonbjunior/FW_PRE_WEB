import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { flashAvr, parseIntelHex } from '../src/avr.ts';
import type { Release } from '../shared/types.ts';

const hexPath = 'D:/PREMIUM/Ploader/Firmwares/000-RTC_ARDUINO_NANO/RTC.ino.hex';

test('HEX real do Nano e lido em paginas e checksums incorretos sao rejeitados', async () => {
  const source = await readFile(hexPath, 'utf8');
  const pages = parseIntelHex(source);
  assert.equal(pages.length, 39);
  assert.equal(pages[0].address, 0);
  assert.equal(pages.at(-1)?.address, 4864);
  assert.equal(pages.every(page => page.bytes.length === 128), true);
  assert.throws(() => parseIntelHex(source.replace(':10000000', ':10000100')), /checksum/);
  assert.throws(() => parseIntelHex(':00000001FF'), /sem dados/);
});

test('STK500v1 confirma assinatura, grava paginas, le de volta e reinicia', async () => {
  const file = await readFile(hexPath);
  const release: Release = { id: '215944f6-c047-4822-b52f-3b6241ec9998', productId: '000-rtc_arduino_nano',
    productName: 'RTC Nano', version: '1.0.0', platform: 'avr', chip: 'm328p', hardware: 'padrao', channel: 'stable', status: 'published',
    notes: '', createdAt: '', config: { mcu: 'm328p', programmer: 'stk500', baud: 57600 },
    artifacts: [{ name: 'RTC.ino.hex', size: file.length, sha256: createHash('sha256').update(file).digest('hex'), address: null, key: 'hex' }] };
  const flash = new Uint8Array(0x8000).fill(0xff);
  let address = 0;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const commands: number[] = [];
  const fakePort = {
    getInfo() { return { usbVendorId: 0x1a86, usbProductId: 0x7523 }; },
    readable: null as ReadableStream<Uint8Array> | null,
    writable: null as WritableStream<Uint8Array> | null,
    async open() {
      this.readable = new ReadableStream({ start(c) { controller = c; } });
      this.writable = new WritableStream({ write(chunk: Uint8Array) {
        assert.equal(chunk.at(-1), 0x20);
        const opcode = chunk[0]; commands.push(opcode);
        let body: number[] = [];
        if (opcode === 0x75) body = [0x1e, 0x95, 0x0f];
        if (opcode === 0x55) address = (chunk[1] + chunk[2] * 256) * 2;
        if (opcode === 0x64) { assert.equal(chunk[3], 0x46); flash.set(chunk.slice(4, -1), address); }
        if (opcode === 0x74) body = [...flash.slice(address, address + 128)];
        controller.enqueue(Uint8Array.from([0x14, ...body, 0x10]));
      } });
    },
    async setSignals() {},
    async close() {},
  };
  const originalWindow = globalThis.window;
  const originalNavigator = globalThis.navigator;
  const originalFetch = globalThis.fetch;
  const events: string[] = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { isSecureContext: true } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serial: { requestPort: async () => fakePort } } });
  globalThis.fetch = async (input, options) => {
    if (String(input).includes('/files/')) return new Response(file, { status: 200 });
    const body = JSON.parse(String(options?.body)) as { action: string };
    events.push(body.action);
    return new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    let progress = 0;
    await flashAvr(release, 'nano-old', () => {}, value => { progress = value; });
    assert.equal(progress, 100);
    assert.equal(commands.filter(command => command === 0x64).length, 39);
    assert.equal(commands.filter(command => command === 0x74).length, 39);
    assert.ok(commands.includes(0x51));
    assert.deepEqual(events, ['flash.started', 'flash.completed']);
  } finally {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator });
    globalThis.fetch = originalFetch;
  }
});
