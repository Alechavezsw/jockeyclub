import { useEffect, useMemo, useRef, useState } from 'react';
import { useModalA11y } from '../../hooks/useModalA11y';
import { createPortal } from 'react-dom';
import { Gauge, X } from 'lucide-react';
import { incomePulse } from '../../domain/accounting/incomePulse';
import { todayISODateAR } from '../../lib/arDate';

const COLOR = {
  cuotas: '#e2b657',
  reservas: '#2f9e6b',
  pileta: '#4f93c0',
  colonia: '#d07a3a',
  porteria: '#c47a45',
  otros: '#9a9488',
};

function polar(cx, cy, radius, angle) {
  const rad = (Math.PI / 180) * angle;
  return [cx + radius * Math.cos(rad), cy + radius * Math.sin(rad)];
}

function arcPath(start, end) {
  const [x1, y1] = polar(110, 108, 78, start);
  const [x2, y2] = polar(110, 108, 78, end);
  const large = end - start > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A 78 78 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function GaugeDial({ pulse }) {
  const ratio = pulse.ceiling > 0 ? Math.min(1, pulse.total / pulse.ceiling) : 0;
  const needle = -90 + ratio * 180;
  let cursor = 180;
  const span = ratio * 180;
  const segments = pulse.parts.map((part) => {
    const width = pulse.total > 0 ? (part.amount / pulse.total) * span : 0;
    const start = cursor;
    const end = cursor + width;
    cursor = end;
    return { ...part, start, end };
  });

  return (
    <svg className="income-pulse-dial" viewBox="0 0 220 132" role="img" aria-label="Velocímetro de ingresos">
      <path d={arcPath(180, 360)} className="income-pulse-track" />
      {segments.map((part) => (
        part.end - part.start > 0.4 ? (
          <path
            key={part.id}
            d={arcPath(part.start, part.end)}
            className="income-pulse-arc"
            stroke={COLOR[part.id] || COLOR.otros}
          />
        ) : null
      ))}
      <g className="income-pulse-needle" style={{ transform: `rotate(${needle}deg)` }}>
        <line x1="110" y1="108" x2="110" y2="38" />
        <circle cx="110" cy="108" r="5" />
      </g>
    </svg>
  );
}

export default function IncomePulse({
  journalEntries = [],
  chartOfAccounts = [],
  cashMovements = [],
  formatCurrency,
  dock = false,
}) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState('day');
  const sheetRef = useRef(null);
  useModalA11y({ open, onClose: () => setOpen(false), containerRef: sheetRef });
  useEffect(() => {
    if (!open) return undefined;
    const media = window.matchMedia?.('(max-width: 860px)');
    if (!media) return undefined;
    const closeOnDesktop = () => { if (!media.matches) setOpen(false); };
    if (media.addEventListener) {
      media.addEventListener('change', closeOnDesktop);
      return () => media.removeEventListener('change', closeOnDesktop);
    }
    media.addListener(closeOnDesktop);
    return () => media.removeListener(closeOnDesktop);
  }, [open]);
  const today = todayISODateAR();
  const pulse = useMemo(
    () => open ? incomePulse({
      journalEntries,
      chartOfAccounts,
      cashMovements,
      scope,
      today,
    }) : null,
    [open, journalEntries, chartOfAccounts, cashMovements, scope, today],
  );
  const money = typeof formatCurrency === 'function'
    ? formatCurrency
    : (amount) => `$${Math.round(Number(amount) || 0).toLocaleString('es-AR')}`;
  const title = scope === 'month' ? 'Este mes' : 'Hoy';
  const source = pulse?.source === 'diario'
    ? 'Según el diario'
    : pulse?.source === 'caja'
      ? 'Según la caja'
      : '';

  const sheet = open ? (
    <div className="income-pulse-layer" role="presentation">
      <button type="button" className="income-pulse-backdrop" aria-label="Cerrar resumen" onClick={() => setOpen(false)} />
      <section ref={sheetRef} className="income-pulse-sheet" role="dialog" aria-modal="true" aria-label="Resumen de ingresos">
        <header className="income-pulse-head">
          <div>
            <p className="income-pulse-kicker">Dinero que entró</p>
            <h2>{title}</h2>
          </div>
          <button type="button" className="income-pulse-close" onClick={() => setOpen(false)} aria-label="Cerrar">
            <X size={18} />
          </button>
        </header>
        <div className="income-pulse-switch" role="group" aria-label="Período">
          <button type="button" className={scope === 'day' ? 'is-on' : ''} onClick={() => setScope('day')}>Día</button>
          <button type="button" className={scope === 'month' ? 'is-on' : ''} onClick={() => setScope('month')}>Mes</button>
        </div>
        <GaugeDial pulse={pulse} />
        <p className="income-pulse-total tabular-nums">{money(pulse.total)}</p>
        {source ? <p className="income-pulse-source">{source}</p> : null}
        {pulse.parts.length ? (
          <ul className="income-pulse-parts">
            {pulse.parts.map((part) => (
              <li key={part.id}>
                <i style={{ background: COLOR[part.id] || COLOR.otros }} />
                <span>{part.label}</span>
                <b className="tabular-nums">{money(part.amount)}</b>
              </li>
            ))}
          </ul>
        ) : (
          <p className="income-pulse-empty">Todavía no entró dinero en este período.</p>
        )}
      </section>
    </div>
  ) : null;

  if (dock) {
    return (
      <>
        <button
          type="button"
          className="admin-dock-btn"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
        >
          <span className="admin-dock-icon" aria-hidden="true">
            <Gauge size={18} strokeWidth={2} />
          </span>
          <span>Pulso</span>
        </button>
        {sheet ? createPortal(sheet, document.body) : null}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        className="income-pulse-launcher"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
      >
        <Gauge size={18} aria-hidden="true" />
        <span>Pulso</span>
      </button>
      {sheet}
    </>
  );
}
