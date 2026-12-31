import { ESPLoader, Transport } from 'esptool-js';
import SparkMD5 from 'spark-md5';

export class FirmwareTransport extends Transport {
  override async setSignals(dtr?: boolean, rts?: boolean, breakSignal?: boolean): Promise<void> {
    await super.setSignals(dtr, rts, breakSignal);
    // Upstream only updates its cached DTR state for `true`. On Windows the
    // next setRTS replays that cached value, potentially asserting BOOT again.
    if (typeof dtr === 'boolean') await this.setDTR(dtr);
  }
}

export async function resetApplicationSignals(
  transport: Pick<Transport, 'setDTR' | 'setRTS'>,
  nativeUsbOtg = false,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
): Promise<void> {
  await transport.setDTR(false); // BOOT released throughout reset.
  await transport.setRTS(true); // EN low.
  await wait(nativeUsbOtg ? 200 : 100);
  await transport.setRTS(false); // EN high: start application, not downloader.
}

// esptool-js 0.7.1 returns before consuming READ_FLASH's final digest frame.
// Match esptool.py: ACK all bytes, receive MD5, verify, then send another command.
export class FirmwareLoader extends ESPLoader {
  override async readFlash(address: number, size: number, onPacketReceived: ((packet: Uint8Array, progress: number, total: number) => void) | null = null): Promise<Uint8Array> {
    if (!this.IS_STUB) throw new Error('A leitura verificada exige o stub de gravação ativo.');
    if (!Number.isSafeInteger(address) || address < 0 || !Number.isSafeInteger(size) || size <= 0 || address + size > 0x100000000) {
      throw new Error('Endereço ou tamanho de leitura inválido.');
    }
    const request = new Uint8Array(16);
    const words = new DataView(request.buffer);
    words.setUint32(0, address, true);
    words.setUint32(4, size, true);
    words.setUint32(8, 4096, true);
    words.setUint32(12, 64, true); // Same bounded receive window as esptool.py.
    await this.checkCommand('read flash', this.ESP_READ_FLASH, request);

    const result = new Uint8Array(size);
    let received = 0;
    while (received < size) {
      const packet = await this.transport.read(5000);
      if (!(packet instanceof Uint8Array) || packet.length !== Math.min(4096, size - received)) {
        throw new Error(`Resposta de leitura incompleta em 0x${(address + received).toString(16)}. Nenhuma gravação iniciada.`);
      }
      result.set(packet, received);
      received += packet.length;
      const ack = new Uint8Array(4);
      new DataView(ack.buffer).setUint32(0, received, true);
      await this.transport.write(ack);
      onPacketReceived?.(packet, received, size);
    }

    // Receiving this frame also synchronizes the stub's return to command mode.
    // Do not flush or discard it: that can hide corruption and race the next command.
    const digest = await this.transport.read(5000);
    if (!(digest instanceof Uint8Array) || digest.length !== 16) {
      throw new Error('A leitura da flash terminou sem o pacote MD5 do dispositivo.');
    }
    const expected = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
    if (SparkMD5.ArrayBuffer.hash(result.buffer) !== expected) {
      throw new Error('MD5 da leitura da flash divergente. Comunicação interrompida antes da gravação.');
    }
    return result;
  }
}
