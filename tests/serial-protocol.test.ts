import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { ESPLoader, Transport } from 'esptool-js';
import { FirmwareLoader, FirmwareTransport, resetApplicationSignals } from '../src/esp-loader.ts';

// Simulates the stub READ_FLASH wire exchange, including the final raw digest.
// Uses the real ESPLoader command framing/response parser, not a mocked readFlash.
class StubLink {
  frames: Uint8Array[] = [];
  commandOps: number[] = [];
  ackSizes: number[] = [];
  requestWords: number[] = [];
  flash = Uint8Array.from({ length: 16384 }, (_, i) => i % 251);
  corruptDigest = false;
  omitDigest = false;
  truncateData = false;
  extraData = false;
  corruptWrite = false;
  private writing?: { address: number; size: number; chunks: Uint8Array[] };
  private active?: { data: Uint8Array; sent: number };
  getInfo() { return 'Simulated stub UART'; }
  flushInput() { this.frames = []; }
  private response(op: number, value = 0) {
    const frame = new Uint8Array(10);
    frame[0] = 1; frame[1] = op; frame[2] = 2;
    new DataView(frame.buffer).setUint32(4, value, true);
    this.frames.push(frame);
  }
  private dataFrame() {
    const active = this.active!;
    let end = Math.min(active.sent + 4096, active.data.length);
    if (this.truncateData) end--;
    const packet = active.data.slice(active.sent, end);
    this.frames.push(this.extraData ? new Uint8Array([...packet, 0]) : packet);
    active.sent = end;
  }
  async write(packet: Uint8Array) {
    const words = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    if (packet.length === 4) {
      assert.ok(this.active, 'ACK requires an active READ_FLASH');
      const received = words.getUint32(0, true);
      assert.equal(received, this.active.sent);
      this.ackSizes.push(received);
      if (received === this.active.data.length) {
        const digest = new Uint8Array(createHash('md5').update(this.active.data).digest());
        if (this.corruptDigest) digest[0] ^= 255;
        if (!this.omitDigest) this.frames.push(digest);
        this.active = undefined;
      } else this.dataFrame();
      return;
    }
    const op = packet[1];
    this.commandOps.push(op);
    if (op === 0xd2) {
      assert.equal(this.active, undefined, 'commands cannot overlap a flash read');
      this.requestWords = Array.from({ length: 4 }, (_, i) => words.getUint32(8 + 4 * i, true));
      const [address, size] = this.requestWords;
      this.active = { data: this.flash.slice(address, address + size), sent: 0 };
      this.response(op);
      this.dataFrame();
    } else if (op === 0x10) {
      this.writing = { address: words.getUint32(20, true), size: words.getUint32(8, true), chunks: [] };
      this.response(op);
    } else if (op === 0x11) {
      assert.ok(this.writing);
      assert.equal(words.getUint32(12, true), this.writing.chunks.length);
      this.writing.chunks.push(packet.slice(24));
      this.response(op);
    } else if (op === 0x12) {
      assert.ok(this.writing);
      const data = inflateSync(Buffer.concat(this.writing.chunks));
      assert.equal(data.length, this.writing.size);
      if (this.corruptWrite) data[0] ^= 255;
      this.flash.set(data, this.writing.address);
      this.writing = undefined;
      this.response(op);
    } else if (op === 0x13) {
      const address = words.getUint32(8, true), size = words.getUint32(12, true);
      const digest = createHash('md5').update(this.flash.slice(address, address + size)).digest();
      const frame = new Uint8Array(26); frame[0] = 1; frame[1] = op;
      frame[2] = 18; frame.set(digest, 8);
      this.frames.push(frame);
    } else this.response(op, 0x12345678);
  }
  async read(_timeout?: number) {
    const frame = this.frames.shift();
    if (!frame) throw new Error('Serial data stream stopped: simulated stub has no response.');
    return frame;
  }
}

function setup(Loader: typeof ESPLoader = FirmwareLoader) {
  const link = new StubLink();
  const loader = new Loader({ transport: link as unknown as Transport, baudrate: 115200,
    terminal: { clean() {}, write() {}, writeLine() {} } });
  loader.IS_STUB = true;
  loader.chip = { CHIP_NAME: 'ESP32-S3', BOOTLOADER_FLASH_OFFSET: 0 } as ESPLoader['chip'];
  return { link, loader };
}

test('reproduces upstream readFlash leaving the final MD5 response pending', async () => {
  const { link, loader } = setup(ESPLoader);
  await loader.readFlash(0, 512);
  assert.equal(link.frames.length, 1);
  assert.equal(link.frames[0].length, 16, 'unconsumed digest contaminates the next exchange');
});

test('verified scan reads and subsequent command keep the same UART session synchronized', async () => {
  const { link, loader } = setup();
  assert.deepEqual(await loader.readFlash(0, 4096), link.flash.slice(0, 4096));
  assert.equal(link.frames.length, 0);
  assert.deepEqual(await loader.readFlash(4096, 512), link.flash.slice(4096, 4608));
  assert.equal(link.frames.length, 0);
  assert.equal(await loader.readReg(0x6000812c), 0x12345678);
  assert.deepEqual(link.commandOps, [0xd2, 0xd2, 0x0a]);
  assert.deepEqual(link.requestWords, [4096, 512, 4096, 64]);
});

test('multi-block reads ACK cumulative byte counts and validate the final partial block', async () => {
  const { link, loader } = setup();
  const progress: number[] = [];
  const result = await loader.readFlash(0, 9216, (_packet, received) => progress.push(received));
  assert.deepEqual(result, link.flash.slice(0, 9216));
  assert.deepEqual(link.ackSizes, [4096, 8192, 9216]);
  assert.deepEqual(progress, [4096, 8192, 9216]);
  assert.equal(link.frames.length, 0);
});

test('scan then compressed write of three files verifies each MD5 on the same link', async () => {
  const { link, loader } = setup();
  await loader.readFlash(0, 4096);
  await loader.readFlash(4096, 512);
  const fileArray = [0, 4096, 8192].map((address, index) => ({ address, data: new Uint8Array(1024).fill(index + 10) }));
  await loader.writeFlash({ fileArray, flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true,
    calculateMD5Hash: data => createHash('md5').update(data).digest('hex') });
  for (const file of fileArray) assert.deepEqual(link.flash.slice(file.address, file.address + file.data.length), file.data);
  assert.equal(link.commandOps.filter(op => op === 0x13).length, 3);
  assert.equal(link.frames.length, 0);
  assert.equal(await loader.readReg(0x6000812c), 0x12345678, 'link still answers after verified writes');
});

test('a wrong MD5 after writing aborts instead of reporting success', async () => {
  const { link, loader } = setup(); link.corruptWrite = true;
  await assert.rejects(loader.writeFlash({ fileArray: [{ address: 4096, data: new Uint8Array(1024).fill(42) }],
    flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true,
    calculateMD5Hash: data => createHash('md5').update(data).digest('hex') }), /MD5 of file does not match/);
});

test('rejects a corrupted flash-read MD5 before the next command', async () => {
  const { link, loader } = setup(); link.corruptDigest = true;
  await assert.rejects(loader.readFlash(0, 512), /MD5.*divergente/);
  assert.deepEqual(link.commandOps, [0xd2]);
});

test('does not report a successful read when the final digest is missing', async () => {
  const { link, loader } = setup(); link.omitDigest = true;
  await assert.rejects(loader.readFlash(0, 512), /Serial data stream stopped/);
});

for (const mode of ['truncateData', 'extraData'] as const) {
  test(`rejects ${mode} without sending an invalid ACK`, async () => {
    const { link, loader } = setup(); link[mode] = true;
    await assert.rejects(loader.readFlash(0, 4096), /leitura incompleta/);
    assert.equal(link.ackSizes.length, 0);
  });
}

test('rejects invalid address ranges and ROM-only reads without a serial write', async () => {
  const { link, loader } = setup();
  await assert.rejects(loader.readFlash(-1, 512), /inválido/);
  await assert.rejects(loader.readFlash(0, 0), /inválido/);
  await assert.rejects(loader.readFlash(0xffffffff, 512), /inválido/);
  loader.IS_STUB = false;
  await assert.rejects(loader.readFlash(0, 512), /stub/);
  assert.equal(link.commandOps.length, 0);
});

function signalsPort() {
  const state = { dataTerminalReady: false, requestToSend: false };
  const events: SerialOutputSignals[] = [];
  const port = {
    getInfo: () => ({ usbVendorId: 0x10c4, usbProductId: 0xea60 }),
    async setSignals(signals: SerialOutputSignals) {
      events.push({ ...signals });
      Object.assign(state, signals);
    },
  } as unknown as SerialPort;
  return { state, events, port };
}

test('reproduces upstream Windows RTS replay asserting stale BOOT/DTR', async () => {
  const { state, port } = signalsPort();
  const transport = new Transport(port, false);
  await transport.setSignals(true, false);
  await transport.setSignals(false, false);
  assert.equal(state.dataTerminalReady, false);
  await transport.setRTS(false);
  assert.equal(state.dataTerminalReady, true, 'upstream unexpectedly asserts BOOT again');
});

test('fixed transport preserves released BOOT across Windows RTS transitions', async () => {
  const { state, port } = signalsPort();
  const transport = new FirmwareTransport(port, false);
  await transport.setSignals(true, false);
  await transport.setSignals(false, false);
  await transport.setRTS(true);
  assert.equal(state.dataTerminalReady, false);
  await transport.setRTS(false);
  assert.equal(state.dataTerminalReady, false);
  assert.equal(state.requestToSend, false);
});

for (const nativeUsbOtg of [false, true]) {
  test(`application reset releases BOOT before pulsing EN (USB-OTG=${nativeUsbOtg})`, async () => {
    const { state, events, port } = signalsPort();
    const transport = new FirmwareTransport(port, false);
    await transport.setDTR(true); // Prior bootloader mode.
    events.length = 0;
    const delays: number[] = [];
    await resetApplicationSignals(transport, nativeUsbOtg, async ms => { delays.push(ms); });
    assert.equal(events[0].dataTerminalReady, false);
    assert.deepEqual(events.filter(event => event.requestToSend !== undefined).map(event => event.requestToSend), [true, false]);
    assert.ok(events.every(event => event.dataTerminalReady !== true));
    assert.deepEqual(delays, [nativeUsbOtg ? 200 : 100]);
    assert.deepEqual(state, { dataTerminalReady: false, requestToSend: false });
  });
}
