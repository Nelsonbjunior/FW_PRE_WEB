import type { Release, ScanResult } from '../shared/types.ts';
import type { UsbSession } from './usb.ts';

/** Fachada leve: o esptool-js e o MD5 (centenas de KB) só são baixados quando o usuário usa a porta USB. */
export const serialAvailable = () => window.isSecureContext && 'serial' in navigator;
const usb = () => import('./usb.ts');
type Logger = (message: string) => void;

export const scanUsb = async (log: Logger, preferredPort?: SerialPort): Promise<UsbSession> => (await usb()).scanUsb(log, preferredPort);
export const closeUsbSession = async (session: UsbSession): Promise<void> => (await usb()).closeUsbSession(session);
export const flashUpdate = async (session: UsbSession, log: Logger, progress: (value: number) => void, reinstall = false): Promise<Release> => (await usb()).flashUpdate(session, log, progress, reinstall);
export const flashCritical = async (session: UsbSession, releaseId: string, log: Logger, progress: (value: number) => void): Promise<Release> => (await usb()).flashCritical(session, releaseId, log, progress);
export type { ScanResult, UsbSession };
