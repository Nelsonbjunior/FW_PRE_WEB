import type { Evidence, Release } from '../shared/types.ts';
import { compatibleChip } from '../shared/esp.ts';

// Legacy firmware used in the field. This is an identity record only: no old
// binary is stored or offered for download. The target must remain approved.
const knownBuilds = [{
  productId: '020-horimetro_triel',
  sourceVersion: '2.0.0',
  sourceProject: 'horimeter',
  sourceElfSha256: 'ec6af5d7ae9d19c0b2600f4a34ddedea68cd4130c5144fe9cec24b9ce938ef49',
  targetVersion: '2.0.1',
  targetElfSha256: '64a73f1d55d1fed12eedc711a32e847be3184846c85318db30f2ecde957a3a7a',
  chip: 'esp32',
  partitionAddress: 0x10000,
}] as const;

export function recognizeKnownBuild(releases: Release[], evidence: Evidence): { installed: Release; target: Release } | null {
  const descriptor = evidence.descriptor;
  if (!descriptor || (evidence.appCount ?? 1) !== 1 || evidence.partitionAddress === undefined) return null;
  const source = knownBuilds.find(item => item.sourceElfSha256 === descriptor.elfSha256.toLowerCase() &&
    item.sourceProject === descriptor.project && item.partitionAddress === evidence.partitionAddress && compatibleChip(evidence.chip, item.chip));
  if (!source) return null;
  const targets = releases.filter(release => release.productId === source.productId && release.version === source.targetVersion &&
    release.platform === 'esp' && release.status === 'published' && release.channel === 'stable' && !!release.engineeringApproval &&
    release.embedded?.elfSha256 === source.targetElfSha256 && compatibleChip(evidence.chip, release.chip) &&
    release.artifacts.some(artifact => artifact.descriptor?.elfSha256 === source.targetElfSha256 && artifact.address === source.partitionAddress));
  if (targets.length !== 1) return null;
  const target = targets[0];
  return { target, installed: { ...target, id: `known:${source.sourceElfSha256}`, version: source.sourceVersion,
    channel: 'beta', engineeringApproval: undefined, embedded: descriptor, artifacts: [],
    notes: 'Build anterior reconhecido apenas para atualizacao; sem pacote de gravacao.' } };
}
