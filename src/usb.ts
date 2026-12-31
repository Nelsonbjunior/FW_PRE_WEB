import { ESPLoader, ESPRESSIF_VID, Transport, USB_JTAG_SERIAL_PID } from 'esptool-js';
import SparkMD5 from 'spark-md5';
import { compatibleChip, hex, normalizeChip, readEspDescriptor, readPartitionTable, validateUpdateLayout } from '../shared/esp.ts';
import type { Evidence, Release, ScanResult } from '../shared/types.ts';
import { api, download } from './api.ts';
import { FirmwareLoader, FirmwareTransport, resetApplicationSignals } from './esp-loader.ts';

type Logger = (text: string) => void;
export type UsbSession = { port: SerialPort; evidence: Evidence; result: ScanResult; chipName: string; connection?: Awaited<ReturnType<typeof openLoader>> };
export const serialAvailable = () => window.isSecureContext && 'serial' in navigator;

const transientSerialError = (error: unknown) => error instanceof Error && /Serial data stream stopped|No serial data received|Invalid head of packet|Possible serial noise|Failed to connect with the device|invalid response|NetworkError|Failed to open|already open|device has been disconnected/i.test(error.message);

type ConnectionStrategy = { mode: 'default_reset' | 'usb_reset' | 'no_reset'; baudrate: number };
function connectionStrategies(port: SerialPort): ConnectionStrategy[] {
  const usbInfo = port.getInfo();
  const usbJtag = usbInfo.usbVendorId === ESPRESSIF_VID && usbInfo.usbProductId === USB_JTAG_SERIAL_PID;
  return usbJtag
    ? [{ mode: 'default_reset', baudrate: 115200 }, { mode: 'default_reset', baudrate: 115200 }, { mode: 'usb_reset', baudrate: 115200 }, { mode: 'no_reset', baudrate: 115200 }, { mode: 'default_reset', baudrate: 57600 }, { mode: 'usb_reset', baudrate: 115200 }]
    : [{ mode: 'default_reset', baudrate: 115200 }, { mode: 'default_reset', baudrate: 115200 }, { mode: 'default_reset', baudrate: 57600 }, { mode: 'no_reset', baudrate: 115200 }, { mode: 'no_reset', baudrate: 57600 }, { mode: 'default_reset', baudrate: 115200 }];
}

async function pulsePortReset(transport: Transport, nativeUsbOtg = false): Promise<void> {
  // USB-JTAG's connect sequence asserts BOOT; it must never be used as an
  // after-flash reset. Release BOOT first, then pulse EN (esptool.py hard_reset).
  await resetApplicationSignals(transport, nativeUsbOtg);
  await new Promise(resolve => setTimeout(resolve, nativeUsbOtg ? 1800 : 1200));
}
async function openLoader(port: SerialPort, log: Logger, strategy: ConnectionStrategy) {
  const transport = new FirmwareTransport(port, false);
  const loader = new FirmwareLoader({ transport, baudrate: strategy.baudrate, romBaudrate: strategy.baudrate,
    serialOptions: { bufferSize: 65536, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' },
    terminal: { clean() {}, write: log, writeLine: log }, debugLogging: false });
  try {
    log(`Abrindo enlace serial a ${strategy.baudrate} baud; reset ${strategy.mode}…`);
    await loader.main(strategy.mode);
    return { loader, transport };
  } catch (error) {
    const nativeUsbOtg = transport.getVid() === ESPRESSIF_VID && transport.getPid() !== USB_JTAG_SERIAL_PID;
    if (loader.chip) await restartFirmware(loader, transport, log).catch(() => {});
    else await pulsePortReset(transport, nativeUsbOtg).catch(() => {});
    await transport.disconnect().catch(() => {});
    throw error;
  }
}

async function restartFirmware(loader: ESPLoader, transport: Transport, log: Logger): Promise<void> {
  const vid = transport.getVid();
  const pid = transport.getPid();
  const nativeUsbOtg = vid === ESPRESSIF_VID && pid === loader.chip.IMAGE_CHIP_ID;
  const usbJtagSerial = vid === ESPRESSIF_VID && pid === USB_JTAG_SERIAL_PID;
  const esp32s3 = loader.chip.CHIP_NAME.toLowerCase().includes('esp32-s3');

  // ESP-IDF/esptool clears this latched bit on ESP32-S3 before reset. Without
  // it, a successful flash can reboot straight back into the ROM downloader.
  if (esp32s3 && !loader.secureDownloadMode) {
    try {
      log('Clearing ESP32-S3 forced-download mode (ESP-IDF sequence)...');
      await loader.writeReg(0x6000812c, 0, 0x1);
    } catch (error) {
      log(`Warning: could not clear forced-download mode: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Match esptool's S3 USB-OTG path when GPIO0 remains low: clear the ROM
  // download latch, then use the RTC watchdog reset to leave the downloader.
  if (esp32s3 && nativeUsbOtg && !loader.secureDownloadMode) {
    try {
      const strap = await loader.readReg(0x60004038);
      const forceDownload = await loader.readReg(0x6000812c);
      if ((strap & 0x8) === 0 && (forceDownload & 0x1) === 0) {
        log('GPIO0 is low; restarting through the RTC watchdog as esptool does...');
        await loader.writeReg(0x600080b0, 0x50d83aa1);
        await loader.writeReg(0x6000809c, 2000);
        await loader.writeReg(0x60008098, (1 << 31) | (5 << 28) | (1 << 8) | 2);
        await loader.writeReg(0x600080b0, 0);
        await new Promise(resolve => setTimeout(resolve, 1800));
        log('RTC watchdog reset sent. The application is starting.');
        return;
      }
    } catch (error) {
      log(`RTC watchdog reset unavailable; using hardware reset: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  log(`Running hard reset using the esptool/ESP-IDF path (${usbJtagSerial ? 'USB Serial/JTAG' : nativeUsbOtg ? 'USB-OTG' : 'RTS'}).`);
  try {
    await resetApplicationSignals(transport, nativeUsbOtg);
  } catch (error) {
    // Native USB ports can disappear as soon as reset is asserted.
    if (transport.device.readable || transport.device.writable) {
      throw new Error(`Firmware was verified, but the hardware reset failed: ${error instanceof Error ? error.message : String(error)}. Press RESET to start the firmware.`);
    }
    log('USB port re-enumerated during reset.');
  }
  await new Promise(resolve => setTimeout(resolve, nativeUsbOtg ? 1800 : 1200));
  log('Reset completed. The application is starting.');
}
export async function closeUsbSession(session: UsbSession): Promise<void> {
  const connection = session.connection;
  session.connection = undefined;
  if (!connection) return;
  await restartFirmware(connection.loader, connection.transport, () => {}).catch(() => {});
  await connection.transport.disconnect().catch(() => {});
}

async function inspect(loader: ESPLoader, log: Logger, allowMissingDescriptor = false): Promise<Evidence> {
  const chip = normalizeChip(loader.chip.CHIP_NAME);
  if (!chip.startsWith('esp32')) throw new Error('A identificação automática de versão usa o descritor ESP-IDF de ESP32. Este dispositivo exige um protocolo de identificação próprio.');
  log('Lendo tabela de partições, sem apagar ou gravar a flash…');
  const table = await loader.readFlash(0x8000, 0x1000);
  const apps = readPartitionTable(table);
  if (apps.length === 0) throw new Error('Não há partição de aplicação identificável na tabela padrão 0x8000.');
  if (apps.length !== 1) return { chip, appCount: apps.length, active: false };
  const bytes = await loader.readFlash(apps[0].address, 512);
  const descriptor = readEspDescriptor(bytes);
  if (!descriptor && allowMissingDescriptor) return { chip, appCount: 1, partitionAddress: apps[0].address };
  if (!descriptor) throw new Error('Descritor da aplicação não reconhecido. O equipamento pode usar imagem protegida ou formato diferente.');
  log(`Aplicação encontrada: ${descriptor.project} • build ${descriptor.version}`);
  return { chip, appCount: 1, partitionAddress: apps[0].address, descriptor };
}

export async function scanUsb(log: Logger, preferredPort?: SerialPort): Promise<UsbSession> {
  if (!serialAvailable()) throw new Error('Use Chrome ou Edge no computador, em HTTPS, para acessar a porta USB.');
  // requestPort deve permanecer diretamente no fluxo do clique do operador.
  // Em um novo scan sempre pedir a porta ao operador: getPorts() pode retornar um conversor autorizado que não é a placa desejada.
  const port = preferredPort ?? await navigator.serial.requestPort();
  const info = port.getInfo();
  log(info.usbVendorId !== undefined
    ? `Porta USB selecionada: VID ${info.usbVendorId.toString(16).padStart(4, '0')} / PID ${(info.usbProductId ?? 0).toString(16).padStart(4, '0')}.`
    : 'Porta USB selecionada pelo operador.');
  const strategies = connectionStrategies(port);
  let lastError: unknown;
  for (let attempt = 1; attempt <= strategies.length; attempt++) {
    let connection: Awaited<ReturnType<typeof openLoader>> | undefined;
    let keepConnection = false;
    try {
      const strategy = strategies[attempt - 1];
      log(`Tentativa de conexão ${attempt}/${strategies.length}. Mantenha a placa alimentada e sem o Monitor Serial aberto.`);
      connection = await openLoader(port, log, strategy);
      const evidence = await inspect(connection.loader, log);
      const result = await api<ScanResult>('/check', { method: 'POST', body: JSON.stringify(evidence) });
      log(result.message);
      keepConnection = true;
      return { port, evidence, result, chipName: connection.loader.chip.CHIP_NAME, connection };
    } catch (error) {
      lastError = error;
      if (attempt === strategies.length || !transientSerialError(error)) {
        const detail = error instanceof Error ? error.message : String(error);
        if (transientSerialError(error)) throw new Error(`Não foi possível estabilizar a conexão serial após ${attempt} tentativas. Coloque a placa em modo de gravação: mantenha BOOT pressionado, pressione e solte RESET/EN, solte BOOT e tente conectar novamente. Feche também o Monitor Serial/Arduino IDE e confira o cabo USB de dados. Detalhe: ${detail}`);
        throw error;
      }
      log(`A resposta serial não chegou corretamente (${error instanceof Error ? error.message : String(error)}). Limpando e tentando outra sequência de conexão…`);
    } finally {
      if (connection && !keepConnection) {
        await restartFirmware(connection.loader, connection.transport, log).catch(() => {});
        await connection.transport.disconnect().catch(() => {});
      }
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(1800, 500 + attempt * 250)));
  }
  throw lastError instanceof Error ? lastError : new Error('Não foi possível ler o dispositivo pela USB.');
}

function encrypted(count: number): boolean {
  return (count.toString(2).split('1').length - 1) % 2 === 1;
}

export async function assertFlashUnprotected(loader: ESPLoader): Promise<void> {
  if (normalizeChip(loader.chip.CHIP_NAME) === 'esp32') {
    // ESP32 original does not implement GET_SECURITY_INFO. Read the same eFuse
    // words used by Espressif's esptool for flash encryption and secure boot.
    const cryptWord = await loader.readReg(0x3ff5a000);
    const bootWord = await loader.readReg(0x3ff5a018);
    const cryptCount = (cryptWord >>> 20) & 0x7f;
    if (encrypted(cryptCount) || (bootWord & 0x30) !== 0) {
      throw new Error('Secure Boot ou flash encryption habilitado. Gravacao generica bloqueada.');
    }
    return;
  }
  const security = await loader.getSecurityInfo();
  if (security.parsedFlags.SECURE_BOOT_EN || security.parsedFlags.SECURE_DOWNLOAD_ENABLE || encrypted(security.flashCryptCnt)) {
    throw new Error('Secure Boot, flash encryption ou download protegido habilitado. Gravacao generica bloqueada.');
  }
}

export async function flashUpdate(session: UsbSession, log: Logger, progress: (value: number) => void, reinstall = false): Promise<Release> {
  const check = await api<ScanResult>('/check', { method: 'POST', body: JSON.stringify({ ...session.evidence, reinstall }) });
  if ((reinstall ? check.status !== 'repair' : check.status !== 'update') || !check.latest || !check.installed) throw new Error('A operação não foi confirmada para este equipamento. Faça um novo scan.');
  return flashPackage(session, check.latest, log, progress, reinstall, false);
}

export async function flashCritical(session: UsbSession, releaseId: string, log: Logger, progress: (value: number) => void): Promise<Release> {
  const recovery = session.result.status === 'unknown';
  const release = await api<Release>('/critical/eligibility', { method: 'POST', body: JSON.stringify({ releaseId, evidence: session.evidence, recovery }) });
  return flashPackage(session, release, log, progress, false, true);
}

async function flashPackage(session: UsbSession, release: Release, log: Logger, progress: (value: number) => void, reinstall: boolean, critical: boolean): Promise<Release> {
  try {
    return await flashPackageCore(session, release, log, progress, reinstall, critical);
  } catch (error) {
    // Any early abort must leave the device out of the ROM downloader.
    if (session.connection) await closeUsbSession(session);
    throw error;
  }
}

async function flashPackageCore(session: UsbSession, release: Release, log: Logger, progress: (value: number) => void, reinstall: boolean, critical: boolean): Promise<Release> {
  if (release.platform !== 'esp' || !release.embedded || !compatibleChip(session.evidence.chip, release.chip)) throw new Error('Chip ou metadados incompatíveis. Atualização bloqueada.');
  const files: { data: Uint8Array; address: number }[] = [];
  for (const artifact of release.artifacts) {
    if (artifact.address === null) throw new Error('Pacote sem endereço de gravação.');
    log(`Baixando e validando SHA-256: ${artifact.name}`);
    const data = await download(release.id, artifact.key);
    const digest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(data).buffer)));
    if (digest !== artifact.sha256 || data.length !== artifact.size) throw new Error(`Arquivo corrompido: ${artifact.name}. Nenhuma gravação iniciada.`);
    files.push({ data, address: artifact.address });
  }
  let connection: Awaited<ReturnType<typeof openLoader>> | undefined;
  let preflightError: unknown;
  const preflightAttempts: string[] = [];
  const strategies = connectionStrategies(session.port);
  for (let attempt = 1; attempt <= strategies.length; attempt++) {
    let candidate: Awaited<ReturnType<typeof openLoader>> | undefined;
    let strategyLabel = "scan-session";
    let stage = 'abrir enlace';
    let detectedFlashSize: string | undefined;
    let flashSizeDetected = false;
    try {
      log(`Preparando conexão USB e validando a placa antes de gravar (${attempt}/${strategies.length})…`);
      candidate = session.connection;
      session.connection = undefined;
      if (candidate) {
        stage = 'confirmar sessao do scan';
        log('Validando o enlace USB ativo do scan.');
        await candidate.transport.drainInput();
        detectedFlashSize = await candidate.loader.detectFlashSize();
        flashSizeDetected = true;
      } else {
        const strategy = strategies[attempt - 1];
        strategyLabel = `${strategy.mode}/${strategy.baudrate}`;
        candidate = await openLoader(session.port, log, strategy);
      }
      const { loader } = candidate;
      stage = 'consultar protecoes';
      try { await assertFlashUnprotected(loader); }
      catch (error) {
        if (transientSerialError(error)) throw error;
        if (error instanceof Error && /habilitado/.test(error.message)) throw error;
        throw new Error(`Não foi possível confirmar o estado de proteção do chip. Detalhe: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (loader.chip.IMAGE_CHIP_ID !== undefined && release.embedded.chipId !== loader.chip.IMAGE_CHIP_ID) throw new Error('O identificador do chip na imagem não corresponde ao equipamento conectado.');
      stage = 'ler capacidade da flash';
      const flashSize = flashSizeDetected ? detectedFlashSize : await loader.detectFlashSize();
      const sizeMatch = flashSize?.match(/^(\d+)(KB|MB)$/);
      if (!sizeMatch) throw new Error('Capacidade física da flash não confirmada. Atualização bloqueada.');
      const capacity = Number(sizeMatch[1]) * (sizeMatch[2] === 'MB' ? 1048576 : 1024);
      if (files.some(file => file.address + file.data.length > capacity)) throw new Error('O pacote excede a capacidade física da flash do equipamento.');
      stage = 'reler identidade com MD5';
      const fresh = await inspect(loader, log, reinstall);
      const sameBuild = fresh.descriptor?.elfSha256 === session.evidence.descriptor?.elfSha256;
      if (!compatibleChip(fresh.chip, release.chip) || fresh.partitionAddress !== session.evidence.partitionAddress || !sameBuild) throw new Error('O equipamento mudou desde o scan. Faça uma nova identificação.');
      const appArtifact = release.artifacts.find(artifact => artifact.descriptor);
      if (!appArtifact || appArtifact.address === null) throw new Error('Aplicação de destino não identificada no pacote.');
      stage = 'validar particoes com MD5';
      validateUpdateLayout(await loader.readFlash(0x8000, 4096), files, appArtifact.address, appArtifact.size);
      stage = 'confirmar autorizacao do pacote';
      if (critical) {
        const verified = await api<Release>('/critical/eligibility', { method: 'POST', body: JSON.stringify({ releaseId: release.id, evidence: session.evidence, recovery: session.result.status === 'unknown' }) });
        if (verified.id !== release.id) throw new Error('A aprovação ou compatibilidade do pacote mudou. Faça um novo scan.');
      } else {
        const verifiedEvidence = reinstall ? session.evidence : fresh;
        const verified = await api<ScanResult>('/check', { method: 'POST', body: JSON.stringify({ ...verifiedEvidence, reinstall }) });
        if (verified.status !== (reinstall ? 'repair' : 'update') || verified.latest?.id !== release.id) throw new Error('O catálogo mudou ou a versão não está mais disponível. Faça um novo scan.');
      }
      connection = candidate;
      break;
    } catch (error) {
      preflightError = error;
      preflightAttempts.push(`${attempt}:${strategyLabel}:${stage}=${error instanceof Error ? error.message : String(error)}`);
      if (candidate) {
        await restartFirmware(candidate.loader, candidate.transport, log).catch(() => {});
        await candidate.transport.disconnect().catch(() => {});
      }
      if (attempt >= strategies.length || !transientSerialError(error)) {
        const detail = `${error instanceof Error ? error.message : String(error)}; tentativas USB: ${preflightAttempts.join(" | ")}`;
        await api('/device-events', { method: 'POST', body: JSON.stringify({ action: 'flash.preflight_failed', releaseId: release.id, message: detail.slice(0, 500) }) }).catch(() => {});
        if (transientSerialError(error)) {
          throw new Error(`Não foi possível estabilizar a conexão USB antes da gravação. Nenhum byte foi gravado. Feche o Monitor Serial/Arduino IDE, confira o cabo de dados e a alimentação, e tente novamente. Detalhe: ${detail}`);
        }
        throw error;
      }
      log(`Falha serial antes da gravação (${error instanceof Error ? error.message : String(error)}). Reiniciando a sessão USB em 1 segundo…`);
      await new Promise(resolve => setTimeout(resolve, Math.min(1800, 500 + attempt * 250)));
    }
  }
  if (!connection) throw preflightError instanceof Error ? preflightError : new Error('Não foi possível preparar a conexão USB.');
  const { loader, transport } = connection;
  let started = false;
  let resetRequested = false;
  let writeVerified = false;
  try {
    await api('/device-events', { method: 'POST', body: JSON.stringify({ action: 'flash.started', releaseId: release.id }) });
    started = true;
    log(critical ? `Gravando pacote crítico ${release.productName} v${release.version} após validação de compatibilidade.` : reinstall ? 'Regravando a mesma versão nos endereços do pacote. Apagamento completo desativado.' : 'Gravando somente os endereços declarados. Apagamento completo desativado.');
    await loader.writeFlash({ fileArray: files, flashMode: 'keep', flashFreq: 'keep', flashSize: 'keep', eraseAll: false, compress: true,
      calculateMD5Hash: bytes => SparkMD5.ArrayBuffer.hash(Uint8Array.from(bytes).buffer),
      reportProgress: (index, written, total) => progress(Math.min(99, Math.round((index + written / total) / files.length * 100))) });
    writeVerified = true;
    log('Gravação e verificação de memória concluídas. Reiniciando a placa…');
    await restartFirmware(loader, transport, log);
    resetRequested = true;
    await api('/device-events', { method: 'POST', body: JSON.stringify({ action: 'flash.completed', releaseId: release.id, message: 'Escrita e MD5 verificados; reset físico solicitado.' }) }).catch(() => log('Gravação e reset concluídos; não foi possível registrar o evento no servidor.'));
    progress(100);
    return release;
  } catch (error) {
    if (started) await api('/device-events', { method: 'POST', body: JSON.stringify({ action: writeVerified ? 'flash.completed' : 'flash.failed', releaseId: release.id, message: error instanceof Error ? error.message.slice(0, 500) : 'Erro USB' }) }).catch(() => {});
    if (writeVerified && error instanceof Error && /reset automático não foi confirmado/i.test(error.message)) throw error;
    if (started && error instanceof Error && /Serial data stream stopped|No serial data received|Invalid head of packet|Possible serial noise/i.test(error.message)) {
      throw new Error('A comunicação USB parou durante a gravação. A placa pode ter ficado parcialmente gravada: mantenha o cabo conectado e use “Regravar” nesta tela para restaurar o mesmo pacote.');
    }
    throw error;
  } finally {
    if (!resetRequested) await restartFirmware(loader, transport, log).catch(() => {});
    await transport.disconnect().catch(() => {});
  }
}
