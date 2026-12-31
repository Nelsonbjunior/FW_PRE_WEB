import { useMemo } from 'react';
import { brandUrl, useBrandVersion } from './brand.ts';
import { cssVars } from './css-vars.ts';

/** Pseudo-aleatório determinístico: a arte é a mesma a cada carga, sem sorteio em tempo de execução. */
const rand = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

type Trace = { d: string; len: number; delay: number; duration: number; node: [number, number]; gate: [number, number, boolean] | null; hot: boolean };
const CX = 400, CY = 500, HALF = 120, PINS = 10, GAP = 20, STUB = 16;

/** Trilhas em ângulo de 45° saindo dos pinos da CPU, como em um layout de placa, com leque sem cruzamentos. */
function buildTraces(): Trace[] {
  const traces: Trace[] = [];
  let seed = 1;
  for (const side of ['top', 'bottom', 'left', 'right'] as const) {
    const sign = side === 'top' || side === 'left' ? -1 : 1;
    const horizontalSide = side === 'left' || side === 'right';
    for (let i = 0; i < PINS; i++) {
      const offset = (i - (PINS - 1) / 2) * GAP;
      const fan = (i - (PINS - 1) / 2) * 17;
      const out = (n: number) => HALF + n; // distância a partir do centro, ao longo do eixo de saída
      const bend = out(STUB + 34 + (side === 'top' || side === 'bottom' ? 0 : 6));
      const reach = Math.min(horizontalSide ? 370 : 470, out(STUB + 110 + Math.floor(rand(seed++) * 6) * 26 + Math.abs(fan) * 0.9));
      // ponto no sistema (eixo = saída, lado = deslocamento transversal) → coordenadas da tela
      const P = (axis: number, lateral: number): [number, number] => horizontalSide ? [CX + sign * axis, CY + lateral] : [CX + lateral, CY + sign * axis];
      const fanEnd = offset + fan;
      const diagLen = Math.abs(fan);
      const a = P(HALF, offset), b = P(out(STUB), offset), c = P(bend, offset), e = P(bend + diagLen, fanEnd), f = P(reach, fanEnd);
      const wide = i === 0 || i === PINS - 1;
      let d = `M${a[0]} ${a[1]}L${b[0]} ${b[1]}L${c[0]} ${c[1]}L${e[0]} ${e[1]}L${f[0]} ${f[1]}`;
      let end = f;
      if (wide) { const s = fan >= 0 ? 1 : -1; const jog = 24 + rand(seed++) * 16; const g = P(reach + jog, fanEnd + s * jog); const h = P(reach + jog + 24 + rand(seed++) * 20, fanEnd + s * jog); d += `L${g[0]} ${g[1]}L${h[0]} ${h[1]}`; end = h; }
      const mid = P((bend + diagLen + reach) / 2, fanEnd);
      const hasGate = i % 3 === 1 && Math.abs(reach - bend - diagLen) > 50;
      traces.push({ d, len: 1, delay: -rand(seed++) * 7, duration: 3.6 + rand(seed++) * 3.4, node: end, gate: hasGate ? [mid[0], mid[1], horizontalSide] : null, hot: rand(seed++) > 0.55 });
    }
  }
  return traces;
}

/** Fundo do login: um processador com trilhas, pulsos de dados e transistores comutando. Decorativo. */
export function CircuitArt() {
  const traces = useMemo(buildTraces, []);
  const iconVersion = useBrandVersion();
  const cells = useMemo(() => {
    const list: { x: number; y: number; delay: number; on: boolean }[] = [];
    for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
      if (row >= 2 && row <= 5 && col >= 2 && col <= 5) continue;
      list.push({ x: CX - HALF + 22 + col * 22, y: CY - HALF + 22 + row * 22, delay: -rand(row * 9 + col) * 6, on: rand(row * 17 + col * 3) > 0.45 });
    }
    return list;
  }, []);
  const dots = useMemo(() => { const out: [number, number][] = []; for (let x = 20; x < 800; x += 40) for (let y = 20; y < 1000; y += 40) out.push([x, y]); return out; }, []);
  return <svg className="circuit" viewBox="0 0 800 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
    <defs>
      <radialGradient id="cx-glow" cx="50%" cy="50%" r="50%"><stop offset="0" stopColor="#86e06b" stopOpacity=".16" /><stop offset=".55" stopColor="#1f8f6a" stopOpacity=".05" /><stop offset="1" stopColor="#0f1411" stopOpacity="0" /></radialGradient>
      <linearGradient id="cx-die" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#17211b" /><stop offset="1" stopColor="#0f1612" /></linearGradient>
    </defs>
    <g className="cx-dots">{dots.map(([x, y]) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1" />)}</g>
    <circle cx={CX} cy={CY} r="400" fill="url(#cx-glow)" />
    <g className="cx-traces">{traces.map((trace, index) => <path key={index} d={trace.d} />)}</g>
    <g className="cx-pulses">{traces.map((trace, index) => <path key={index} d={trace.d} pathLength={100} className={trace.hot ? 'hot' : ''} ref={cssVars({ '--dur': `${trace.duration}s`, '--delay': `${trace.delay}s` })} />)}</g>
    <g className="cx-nodes">{traces.map((trace, index) => <circle key={index} cx={trace.node[0]} cy={trace.node[1]} r="3.4" ref={cssVars({ '--delay': `${trace.delay}s`, '--dur': `${trace.duration}s` })} />)}</g>
    <g className="cx-gates">{traces.filter(trace => trace.gate).map((trace, index) => {
      const [x, y, horizontal] = trace.gate!;
      return <g key={index} transform={`translate(${x} ${y}) rotate(${horizontal ? 90 : 0})`} ref={cssVars({ '--delay': `${trace.delay}s`, '--dur': `${trace.duration}s` })}>
        <rect x="-7" y="-5" width="14" height="10" rx="1.5" /><path d="M-10 -9H10M0 -9V-5" />
      </g>;
    })}</g>
    <g className="cx-chip">
      {Array.from({ length: PINS }, (_, i) => { const offset = (i - (PINS - 1) / 2) * GAP; return <g key={i}>
        <rect x={CX + offset - 3} y={CY - HALF - STUB} width="6" height={STUB} /><rect x={CX + offset - 3} y={CY + HALF} width="6" height={STUB} />
        <rect x={CX - HALF - STUB} y={CY + offset - 3} width={STUB} height="6" /><rect x={CX + HALF} y={CY + offset - 3} width={STUB} height="6" />
      </g>; })}
      <rect className="cx-body" x={CX - HALF} y={CY - HALF} width={HALF * 2} height={HALF * 2} rx="10" />
      <rect className="cx-die" x={CX - HALF + 14} y={CY - HALF + 14} width={HALF * 2 - 28} height={HALF * 2 - 28} rx="5" />
      <path className="cx-notch" d={`M${CX - HALF + 8} ${CY - HALF + 24}a16 16 0 0 1 16 -16`} />
      {cells.map((cell, index) => <rect key={index} className={`cx-cell ${cell.on ? 'on' : ''}`} x={cell.x} y={cell.y} width="16" height="16" rx="2" ref={cssVars({ '--delay': `${cell.delay}s` })} />)}
      <image href={brandUrl('icon', iconVersion)} x={CX - 44} y={CY - 44} width="88" height="88" preserveAspectRatio="xMidYMid meet" className="cx-core" />
    </g>
  </svg>;
}
