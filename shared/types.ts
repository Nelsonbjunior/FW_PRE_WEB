export type Platform = 'esp' | 'avr' | 'jlink';
export type Channel = 'stable' | 'beta';
export type EspDescriptor = { version: string; project: string; elfSha256: string; idf: string; date: string; chipId: number };
export type Artifact = { name: string; size: number; sha256: string; address: number | null; key: string; descriptor?: EspDescriptor };
export type Release = {
  id: string; productId: string; productName: string; version: string; platform: Platform;
  chip: string; hardware: string; channel: Channel; status: 'pending' | 'published' | 'withdrawn'; notes: string;
  createdAt: string; artifacts: Artifact[]; config: Record<string, unknown>; embedded?: EspDescriptor;
  engineeringApproval?: { validatedBy: string; validatedAt: string };
  /** Caminho relativo (com /) do pacote dentro da pasta FIRMWARE. */
  folder?: string;
};
export type Product = { id: string; name: string; platform: Platform; chip: string; releases: Release[] };
export type Evidence = { chip: string; descriptor?: EspDescriptor; partitionAddress?: number; appCount?: number; protocol?: string; productId?: string; hardware?: string; version?: string; active?: boolean; reinstall?: boolean };
export type ScanResult = { status: 'current' | 'repair' | 'update' | 'unknown' | 'ambiguous' | 'ahead' | 'withdrawn'; message: string; installed: Release | null; latest: Release | null; evidence: Evidence };
export type AuditEvent = { id: number; action: string; detail: string; createdAt: string };
export type FolderStatus = 'imported' | 'synced' | 'waiting' | 'conflict' | 'invalid';
export type FolderPackage = { path: string; status: FolderStatus; message: string; productName?: string; version?: string; hardware?: string; releaseId?: string; updatedAt: string };
export type SyncSummary = { watching: boolean; lastScan: string | null; packages: number; conflicts: number; invalid: number; waiting: number };
export type FolderState = SyncSummary & { dir: string; entries: FolderPackage[] };
