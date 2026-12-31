import test from 'node:test';
import assert from 'node:assert/strict';
import type { ESPLoader } from 'esptool-js';
import { assertFlashUnprotected } from '../src/usb.ts';

function classicEsp32(cryptCount = 0, secureBootBits = 0) {
  const addresses: number[] = [];
  const loader = {
    chip: { CHIP_NAME: 'ESP32' },
    readReg: async (address: number) => {
      addresses.push(address);
      return address === 0x3ff5a000 ? cryptCount << 20 : secureBootBits;
    },
    getSecurityInfo: async () => { throw new Error('unsupported on ESP32'); },
  } as unknown as ESPLoader;
  return { loader, addresses };
}

test('ESP32 original verifica eFuses sem comando de seguranca inexistente', async () => {
  const { loader, addresses } = classicEsp32();
  await assertFlashUnprotected(loader);
  assert.deepEqual(addresses, [0x3ff5a000, 0x3ff5a018]);
});

test('ESP32 original bloqueia flash criptografada e secure boot', async () => {
  await assert.rejects(assertFlashUnprotected(classicEsp32(1).loader), /flash encryption/);
  await assert.rejects(assertFlashUnprotected(classicEsp32(0, 1 << 4).loader), /Secure Boot/);
  await assert.rejects(assertFlashUnprotected(classicEsp32(0, 1 << 5).loader), /Secure Boot/);
  await assertFlashUnprotected(classicEsp32(3).loader); // Even number of burned bits disables encryption.
});
