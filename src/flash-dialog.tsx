import { ArrowDownToLine, ArrowRight, CheckCircle2, CircleHelp, Cpu, Fingerprint, LoaderCircle, PlugZap, ShieldCheck, Usb } from 'lucide-react';
import type { Release, ScanResult } from '../shared/types.ts';
import { serialAvailable } from './usb-api.ts';
import type { UsbSession } from './usb-api.ts';
import { Modal, relativeDate, shortName } from './ui.tsx';

/** Janela "Gravar firmware" para ESP32: 1) conectar e identificar a placa, 2) escolher a versão, 3) gravar. */
export function FlashDialog({ release, options, onSelect, session, scan, busy, recover, onConnect, onDisconnect, onFlash, onClose }: {
  release: Release; options: Release[]; onSelect: (release: Release) => void; session: UsbSession | null; scan: ScanResult | null; busy: boolean; recover: boolean;
  onConnect: () => void; onDisconnect: () => void; onFlash: (release: Release) => void; onClose: () => void;
}) {
  const identified = !!(session && scan && (scan.installed || recover));
  const crossProject = !!scan?.installed && scan.installed.productId !== release.productId;
  const deviceTitle = !session ? 'Nenhum dispositivo conectado' : scan?.installed ? `${shortName(scan.installed.productName)} v${scan.installed.version}`
    : recover ? `Horímetro (build não cadastrado) ${scan?.evidence.descriptor?.version ?? ''}` : 'Dispositivo conectado, build não reconhecido';
  const deviceText = !session ? 'Conecte o cabo USB e escolha a porta no navegador (Chrome ou Edge). A placa entra no modo de gravação sem apagar a flash.' : scan?.message ?? '';
  return <Modal title="Gravar firmware" subtitle={`${shortName(release.productName)} · ${release.chip.toUpperCase()} · USB direto no navegador`} onClose={() => { if (!busy) onClose(); }} wide>
    <div className="flash-steps">
      <section className={`flash-step ${session ? 'done' : 'current'}`}>
        <span className="step-num">{session ? <CheckCircle2 size={18} /> : '1'}</span>
        <div className="step-body">
          <h3>Dispositivo</h3>
          <div className="device-line"><Cpu size={18} /><div><strong>{deviceTitle}</strong><small>{deviceText}</small></div></div>
          <div className="step-actions">
            <button className={`btn ${session ? 'secondary' : 'primary'} small`} disabled={busy || !serialAvailable()} onClick={onConnect}>{busy ? <LoaderCircle className="spin" size={15} /> : <Usb size={15} />}{session ? 'Ler novamente' : 'Conectar dispositivo'}</button>
            {session && <button className="btn secondary small" disabled={busy} onClick={onDisconnect}><PlugZap size={15} /> Desconectar</button>}
          </div>
          {!serialAvailable() && <p className="step-warn">Este navegador não tem Web Serial. Use Chrome ou Edge no computador, com HTTPS.</p>}
          {session && !identified && <p className="step-warn">A gravação exige um build reconhecido no catálogo (ou o modo de recuperação do horímetro). Importe a versão instalada na área administrativa para liberar esta placa.</p>}
        </div>
      </section>
      <section className={`flash-step ${identified ? 'current' : ''}`}>
        <span className="step-num">2</span>
        <div className="step-body">
          <h3>Firmware</h3>
          {options.length > 1 && <label className="version-select">Versão a gravar<select value={release.id} disabled={busy} onChange={event => { const next = options.find(item => item.id === event.target.value); if (next) onSelect(next); }}>{options.map(item => <option key={item.id} value={item.id}>v{item.version} · HW {item.hardware}{item.id === options[0].id ? ' · mais recente' : ''}</option>)}</select></label>}
          <div className="firmware-card">
            <div><strong>{shortName(release.productName)}</strong><span className="mono">v{release.version}</span></div>
            <small><ShieldCheck size={13} /> Validado por {release.engineeringApproval?.validatedBy} em {release.engineeringApproval?.validatedAt ? relativeDate(release.engineeringApproval.validatedAt) : '—'} · HW {release.hardware}</small>
            {release.embedded && <small className="mono"><Fingerprint size={13} /> {release.embedded.project} · ELF {release.embedded.elfSha256.slice(0, 16)}…</small>}
            {release.notes && <p>{release.notes}</p>}
          </div>
          {crossProject && <p className="step-warn">Gravação entre projetos: o firmware atual da placa ({shortName(scan!.installed!.productName)}) será substituído por {shortName(release.productName)}.</p>}
        </div>
      </section>
      <section className={`flash-step ${identified ? 'current' : ''}`}>
        <span className="step-num">3</span>
        <div className="step-body">
          <h3>Gravar</h3>
          <p className="step-hint">Chip, tabela de partições, revisão de hardware e SHA-256 são conferidos antes da escrita. A memória é verificada por MD5 e a placa reinicia no final.</p>
          <div className="step-actions"><button className="btn accent" disabled={busy || !identified} onClick={() => onFlash(release)}><ArrowDownToLine size={16} /> Gravar v{release.version} neste dispositivo <ArrowRight size={15} /></button></div>
        </div>
      </section>
    </div>
    <div className="info-strip"><CircleHelp size={18} /><p>Mantenha o cabo e a alimentação conectados até o fim. Somente versões estáveis aprovadas pela engenharia aparecem aqui.</p></div>
  </Modal>;
}
