import { useEffect, useState } from 'react';
import { ArrowDownToLine, LoaderCircle, RefreshCw, Usb, Zap } from 'lucide-react';
import type { Release } from '../shared/types.ts';
import { api } from './api.ts';
import { cssVars } from './css-vars.ts';
import { checkJlink, flashJlink, pairJlink } from './jlink.ts';
import { serialAvailable } from './usb-api.ts';
import { flashAvr } from './avr.ts';
import type { AvrBoard } from './avr.ts';
import { Modal, errorMessage } from './ui.tsx';

export function AvrModal({ release, onClose, onSuccess }: { release: Release; onClose: () => void; onSuccess: () => Promise<void> }) {
  const [board, setBoard] = useState<AvrBoard>(Number(release.config.baud) === 57600 ? 'nano-old' : 'uno');
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState(0);
  const [messages, setMessages] = useState<string[]>([]);
  const [error, setError] = useState('');
  const start = async () => {
    if (working) return;
    if (!window.confirm(`Gravar ${release.productName} v${release.version} no Arduino selecionado?\n\nConfirme que a placa usa ATmega328P. O site verificara a assinatura do chip e comparara a flash apos gravar.`)) return;
    setWorking(true); setError(''); setProgress(0); setMessages([]);
    try {
      await flashAvr(release, board, message => setMessages(previous => [...previous.slice(-29), message]), setProgress);
      await onSuccess();
    } catch (e) { if (!(e instanceof DOMException && e.name === 'NotFoundError')) setError(errorMessage(e)); }
    finally { setWorking(false); }
  };
  return <Modal title="Gravação Arduino Nano / Uno" subtitle={`${release.productName} v${release.version} · ATmega328P`} onClose={() => { if (!working) onClose(); }}>
    <div className="jlink-steps">
      <p>Selecione a placa e a porta USB neste computador. A identificação CH340 pode aparecer como VID 1A86 / PID 7523; ela não identifica sozinha o microcontrolador.</p>
      <label>Placa e bootloader<select value={board} onChange={event => setBoard(event.target.value as AvrBoard)} disabled={working}>
        <option value="nano-old">Nano clássico · 57600 baud</option>
        <option value="nano-new">Nano bootloader novo · 115200 baud</option>
        <option value="uno">Uno · 115200 baud</option>
      </select></label>
      <p>A gravação só começa após confirmar a assinatura ATmega328P (1E 95 0F). Todas as páginas gravadas são lidas e comparadas antes do reset.</p>
      {working && <div className="flash-progress-label"><span>{progress < 50 ? 'Gravando' : 'Verificando'}</span><strong>{progress}%</strong></div>}
      {working && <div className="flash-progress-track"><span ref={cssVars({ '--w': `${Math.max(2, progress)}%` })} /></div>}
      {messages.length > 0 && <pre className="flash-console">{messages.join('\n')}</pre>}
      {error && <div role="alert" className="error-box">{error}</div>}
      <div className="modal-actions"><button className="btn secondary" disabled={working} onClick={onClose}>Fechar</button><button className="btn primary" disabled={working || !serialAvailable()} onClick={start}>{working ? <LoaderCircle className="spin" size={17} /> : <Zap size={17} />} Gravar e verificar</button></div>
    </div>
  </Modal>;
}

const TOKEN_KEY = 'fw.jlink.pairing';
const validToken = (value: string) => /^[A-Fa-f0-9]{32}$/.test(value.trim());
const loadToken = (): string => { try { const saved = localStorage.getItem(TOKEN_KEY) ?? ''; return validToken(saved) ? saved.toUpperCase() : ''; } catch { return ''; } };
const saveToken = (value: string) => { try { if (validToken(value)) localStorage.setItem(TOKEN_KEY, value.trim().toUpperCase()); } catch { /* armazenamento indisponível */ } };

export function JlinkModal({ release, onClose, onSuccess }: { release: Release; onClose: () => void; onSuccess: () => Promise<void> }) {
  const [token, setToken] = useState(loadToken);
  const [found, setFound] = useState(false);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [pairMessage, setPairMessage] = useState(loadToken() ? 'Código salvo neste navegador em uso. Procurando a ponte para confirmar…' : 'Procurando a ponte neste computador...');
  const detectBridge = async () => {
    try {
      const pair = await pairJlink();
      if (pair.version !== 2) throw new Error('Ponte antiga detectada. Feche a janela antiga e baixe JLink-Premium-v2.zip.');
      if (!/^[A-Fa-f0-9]{32}$/.test(pair.token)) throw new Error('Código recebido da ponte é inválido.');
      setToken(pair.token.toUpperCase()); saveToken(pair.token); setFound(true);
      setPairMessage(pair.jlinkReady ? 'Ponte localizada. Código preenchido automaticamente.' : 'Ponte localizada, mas o software SEGGER ainda não está instalado. Instale-o e reinicie a ponte.');
    } catch (e) {
      setPairMessage(errorMessage(e).includes('Ponte antiga') || errorMessage(e).includes('Rota nao encontrada') ? 'Ponte antiga detectada. Feche-a e execute INICIAR-JLINK.cmd do ZIP v2 em uma pasta nova.' : 'Ponte ainda não localizada. Execute INICIAR-JLINK.cmd do ZIP v2 neste computador; a página tentará novamente.');
    }
  };
  useEffect(() => {
    if (found) return;
    void detectBridge();
    const interval = window.setInterval(() => { void detectBridge(); }, 5000);
    return () => window.clearInterval(interval);
  }, [found]);
  useEffect(() => { saveToken(token); }, [token]);
  const start = async () => {
    if (working) return;
    setWorking(true); setError(''); setMessage('Conferindo a ponte J-Link...');
    try {
      const status = await checkJlink(token.trim().toUpperCase());
      if (status.version !== 2) throw new Error('Ponte antiga em execução. Feche-a e abra a versão v2 antes de gravar.');
      if (!status.jlink) throw new Error('A ponte está ativa, mas o software SEGGER J-Link não está instalado. Instale-o e reinicie a ponte.');
      setMessage(status.probe.length ? `Gravador detectado: ${status.probe.join(', ')}` : 'Ponte ativa. O J-Link verificará a conexão com o alvo ao iniciar.');
      if (!window.confirm(`Gravar ${release.productName} v${release.version} no chip ${String(release.config.device)}?\n\nConfirme que a placa e a revisão de hardware correspondem ao pacote. Mantenha J-Link, USB e alimentação conectados até o reset.`)) return;
      setMessage('Baixando pacote validado e conferindo SHA-256...');
      await api('/device-events', { method: 'POST', body: JSON.stringify({ action: 'flash.started', releaseId: release.id, message: 'J-Link LPC11XXX via ponte local' }) });
      setMessage('Gravando, verificando e reiniciando pelo Ploader/J-Link. Veja o console da ponte.');
      await flashJlink(release, token.trim().toUpperCase());
      await api('/device-events', { method: 'POST', body: JSON.stringify({ action: 'flash.completed', releaseId: release.id, message: 'J-Link LPC11XXX concluído pela ponte local' }) }).catch(() => {});
      await onSuccess();
    } catch (e) {
      setError(errorMessage(e));
      await api('/device-events', { method: 'POST', body: JSON.stringify({ action: 'flash.failed', releaseId: release.id, message: errorMessage(e).slice(0, 400) }) }).catch(() => {});
    } finally { setWorking(false); }
  };
  return <Modal title="Gravação LPC11XXX" subtitle={`${release.productName} v${release.version} · ${String(release.config.device)}`} onClose={() => { if (!working) onClose(); }}>
    <div className="jlink-steps">
      <p>1. Neste computador, <a className="btn secondary" href="/api/jlink/companion?v=2" download="JLink-Premium-v2.zip"><ArrowDownToLine size={16} /> Baixar ponte J-Link v2</a></p>
      <p>2. Extraia <strong>JLink-Premium-v2.zip</strong> em uma pasta fixa e execute <strong>INICIAR-JLINK.cmd</strong>. A ponte roda <strong>oculta, sem janela</strong>. Para iniciar junto com o Windows, execute uma vez <strong>INICIO-AUTOMATICO-JLINK.cmd</strong>. Feche a ponte antiga antes (PARAR-JLINK.cmd).</p>
      <p>Se faltar o software SEGGER ou houver problema no driver, execute <strong>INSTALAR-JLINK.cmd</strong> desse mesmo ZIP e depois reinicie a ponte.</p>
      <p>3. Conecte o J-Link à placa. O código aparecerá abaixo assim que a ponte iniciar.</p>
      <div className="jlink-pair-panel" role="status"><span>{pairMessage}</span><strong>{/^[A-Fa-f0-9]{32}$/.test(token.trim()) ? token.trim().toUpperCase() : 'Aguardando ponte J-Link'}</strong><button className="btn secondary small" type="button" disabled={working} onClick={() => void detectBridge()}><RefreshCw size={15} /> Detectar ponte e código</button></div>
      <label>Código de pareamento <small>(preenchimento automático ou manual)</small><input value={token} onChange={event => setToken(event.target.value)} maxLength={32} autoComplete="off" placeholder="Abra a ponte J-Link neste computador" /></label>
      {message && <div className="info-strip"><Usb size={17} /><p>{message}</p></div>}
      {error && <div role="alert" className="error-box">{error}</div>}
      <div className="modal-actions"><button className="btn secondary" disabled={working} onClick={onClose}>Fechar</button><button className="btn primary" disabled={working || !/^[a-fA-F0-9]{32}$/.test(token.trim())} onClick={start}>{working ? <LoaderCircle className="spin" size={17} /> : <Zap size={17} />} Gravar firmware</button></div>
    </div>
  </Modal>;
}

export function FlashProgressModal({ title, progress }: { title: string; progress: number }) {
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);
  const value = Math.max(2, Math.min(100, progress));
  const phase = progress >= 100 ? 'Reiniciando o dispositivo...' : progress > 1 ? 'Gravando firmware...' : 'Preparando a comunicacao UART...';
  return <div className="flash-overlay"><section className="flash-progress-modal" role="dialog" aria-modal="true" aria-labelledby="flash-modal-title"><span className="flash-progress-live"><span className="live-dot" /> GRAVACAO SEGURA</span><h2 id="flash-modal-title">{title}</h2><p>{phase}</p><div className="flash-progress-label"><span>Progresso</span><strong>{Math.round(value)}%</strong></div><div className="flash-progress-track"><span ref={cssVars({ '--w': `${value}%` })} /></div><small>Mantenha o dispositivo conectado. Esta janela fecha apos o reset do firmware.</small></section></div>;
}
