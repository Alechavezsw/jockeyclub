import { useEffect, useMemo, useRef, useState } from 'react';
import {
  composeInsight,
  formatGuideCount,
  formatGuideMoney,
  monthReading,
  openingBriefing,
  openingReviewBriefing,
} from '../../domain/assistant/clubGuide';
import { findMemberInQuery, memberFacts } from '../../domain/assistant/memberFacts';
import { todayISODateAR } from '../../lib/arDate';
import { askJevChat } from '../../data/jevChat';
import { preferDeskReply } from '../../domain/assistant/deskBrain';

function consultaStarters(monthLabel = 'este mes') {
  const mes = String(monthLabel || 'este mes').trim() || 'este mes';
  return [
    {
      id: 'mes',
      label: 'El mes',
      ask: `Leé ${mes}: liquidado, recaudado, % de avance y si llegamos al vencimiento del 10. Decí qué falta y qué conviene hacer.`,
    },
    {
      id: 'mirar',
      label: 'Qué conviene',
      ask: 'Con el libro en vivo, ¿qué conviene mirar ahora? Priorizá 3 acciones concretas (cuotas, caja, padrón, puerta o revisión).',
    },
    {
      id: 'caja',
      label: 'Caja',
      ask: '¿Cómo está la caja hoy? Efectivo, bancos, cheques y qué mirar en movimientos del mes.',
    },
    {
      id: 'puerta',
      label: 'La puerta',
      ask: '¿Qué pasó hoy en portería, pileta y reservas? Cruzá con deudores si aporta.',
    },
    {
      id: 'usar',
      label: 'Enseñame',
      ask: 'Enseñame paso a paso a cobrar una cuota (efectivo, transferencia, tarjeta o Mercado Pago) y a liquidar el mes.',
    },
    {
      id: 'regla',
      label: 'La regla',
      ask: 'Si cobro la cuota de noviembre el 27, ¿es anticipada? Decime la regla y el importe de un socio individual.',
    },
    { id: 'manual', label: 'Manual', ask: null, room: 'manual' },
  ];
}

const FLOAT_HELLO = {
  verdict: 'Preguntame.',
  text: 'Leo la base y las reglas. Pasame un número, un recibo o una regla.',
  figures: [],
  next: null,
  go: null,
};

const seenFloatAsks = new Set();

const REVIEW_STARTERS = [
  { id: 'prioriza', label: 'Priorizá', ask: 'Con la revisión pendiente, ¿por dónde conviene empezar hoy y por qué? Ordená los 3 primeros bloques.' },
  { id: 'plata', label: 'La plata', ask: 'En la revisión, qué hay de plata: sin identificar, cuotas, caja. Qué imputar primero.' },
  { id: 'fichas', label: 'Las fichas', ask: 'Qué fichas del padrón hay que corregir primero y con qué impacto operativo.' },
  { id: 'manual', label: 'Manual', ask: null, room: 'manual' },
];

/** Repregunta sobre el mismo socio: «¿y puede pagar pileta?», «¿qué le falta a ese socio?». */
const FOLLOW_UP = /\b(ese|esa|este|esta|ella|su|sus|mismo|misma)\b/;

function slipTime(iso = new Date()) {
  return new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
}

function JevTile({ label, value, hint, meter }) {
  return (
    <div className="jev-tile">
      <span>{label}</span>
      <b className="tabular-nums">{value}</b>
      {hint ? <em>{hint}</em> : null}
      {meter != null ? (
        <i className="jev-tile-meter" aria-hidden="true">
          <i style={{ width: `${Math.max(0, Math.min(100, meter))}%` }} />
        </i>
      ) : null}
    </div>
  );
}

function JevSlip({ row, goToTab }) {
  return (
    <article className={`jev-slip is-${row.role}`}>
      <p className="jev-slip-meta">
        <span>{row.role === 'user' ? 'Consulta' : 'Dictamen'}</span>
        <time dateTime={row.at}>{slipTime(row.at)}</time>
        {row.role === 'assistant' && row.source ? (
          <em>{row.source === 'gemini' ? 'IA' : 'Libro'}</em>
        ) : null}
      </p>
      {row.verdict ? <h3 className="jev-slip-verdict">{row.verdict}</h3> : null}
      <p className="jev-slip-text">{row.text}</p>
      {row.figures?.length ? (
        <dl className="jev-slip-figures">
          {row.figures.map((item) => (
            <div
              key={`${item.label}-${item.value}`}
              className={item.tone === 'credit' ? 'is-credit' : item.tone === 'error' ? 'is-error' : undefined}
            >
              <dt>{item.label}</dt>
              <dd className="tabular-nums">{item.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {row.lookups?.length ? (
        <ul className="jev-slip-lookups">
          {row.lookups.map((item) => (
            <li key={`${item.label}-${item.detail}`}>
              <b>{item.label}</b>
              {item.detail ? <span>{item.detail}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {row.next ? <p className="jev-slip-next">{row.next}</p> : null}
      {row.go && typeof goToTab === 'function' ? (
        <button type="button" className="jev-slip-go" onClick={() => goToTab(row.go, row.focus || null)}>
          Ir a esa sección
        </button>
      ) : null}
    </article>
  );
}

export default function JevChatDesk({
  brief = {},
  goToTab,
  onOpenManual,
  members = [],
  poolSettings = {},
  variant = 'consulta',
  reviewItems = null,
  layout = 'desk',
  onClose,
  seedAsk = '',
  active = true,
}) {
  const floating = layout === 'float';
  const isReview = variant === 'revision';
  const queue = useMemo(
    () => reviewItems || brief.reviewItems || [],
    [reviewItems, brief.reviewItems],
  );
  const queueKey = useMemo(
    () => queue.map((item) => `${item.id}:${item.count || 0}`).join('|'),
    [queue],
  );
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [messages, setMessages] = useState(() => [
    {
      id: 'open',
      role: 'assistant',
      at: new Date().toISOString(),
      ...(floating
        ? FLOAT_HELLO
        : {
          source: 'libro',
          ...(isReview
            ? openingReviewBriefing({ ...brief, today: todayISODateAR() }, queue)
            : openingBriefing({ ...brief, today: todayISODateAR() })),
        }),
    },
  ]);
  const fieldRef = useRef(null);
  useEffect(() => {
    try {
      const draft = sessionStorage.getItem('jockey-jev-draft');
      if (!draft) return undefined;
      sessionStorage.removeItem('jockey-jev-draft');
      setInput(draft);
    } catch {
      /* ignore */
    }
    return undefined;
  }, []);
  const scroller = useRef(null);
  const lastMember = useRef({ member: null, at: -99 });
  const reading = useMemo(() => monthReading({ ...brief, today: brief.today || todayISODateAR() }), [brief]);
  const starters = isReview ? REVIEW_STARTERS : consultaStarters(brief.monthLabel || reading?.month);
  const tiles = useMemo(() => {
    if (isReview) {
      const first = queue[0];
      return [
        {
          label: 'Pendientes',
          value: formatGuideCount(queue.length),
          hint: queue.length ? 'bloques en la cola' : 'nada para mirar',
        },
        {
          label: 'Primero',
          value: first ? String(first.title || '—').slice(0, 22) : '—',
          hint: first?.detail ? String(first.detail).slice(0, 40) : 'Sin prioridad',
        },
        {
          label: 'Padrón',
          value: brief.bien != null ? formatGuideCount(brief.bien) : '—',
          hint: brief.activos != null ? `${formatGuideCount(brief.activos)} activos` : 'Leyendo fichas',
        },
      ];
    }
    return [
      {
        label: 'El mes',
        value: `${reading.pct}%`,
        hint: `${formatGuideMoney(reading.collected)} de ${formatGuideMoney(reading.liquidated)}`,
        meter: reading.pct,
      },
      {
        label: reading.due.phase === 'after' ? 'Venció' : 'Vence',
        value: reading.due.dueLabel,
        hint: reading.due.phase === 'before'
          ? `Faltan ${reading.due.daysUntil} días`
          : reading.due.phase === 'today'
            ? 'Es hoy'
            : `Hace ${reading.due.daysSince} días`,
      },
      {
        label: 'Padrón',
        value: brief.bien != null ? formatGuideCount(brief.bien) : '—',
        hint: brief.activos != null ? `${formatGuideCount(brief.activos)} activos` : 'Leyendo fichas',
      },
    ];
  }, [brief.activos, brief.bien, isReview, queue, reading]);

  useEffect(() => {
    if (floating) return undefined;
    const open = isReview
      ? openingReviewBriefing({ ...brief, today: brief.today || todayISODateAR() }, queue)
      : openingBriefing({ ...brief, today: brief.today || todayISODateAR() });
    setMessages((curr) => curr.map((row) => (
      row.id === 'open'
        ? { ...row, ...open, source: 'libro' }
        : row
    )));
    return undefined;
  }, [
    brief.activos, brief.bien, brief.collected, brief.deudores, brief.fichas, brief.liquidated,
    brief.monthLabel, brief.today, floating, isReview, queueKey,
  ]);

  useEffect(() => {
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages, busy]);

  const send = (raw) => {
    const text = String(raw || input).trim();
    if (!text || busy) return;
    setInput('');
    setError('');
    const userMsg = { id: `u-${Date.now()}`, role: 'user', at: new Date().toISOString(), text };
    setMessages((curr) => [...curr, userMsg]);
    setBusy(true);
    const today = brief.today || todayISODateAR();
    const folded = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const turn = messages.length;
    const asked = findMemberInQuery(text, members)
      || (FOLLOW_UP.test(folded) && turn - lastMember.current.at <= 4 ? lastMember.current.member : null);
    if (asked) lastMember.current = { member: asked, at: turn };
    const facts = asked ? memberFacts(asked, { today, poolSettings, members }) : null;
    const local = composeInsight(text, { ...brief, today, reviewItems: queue }, { member: facts });
    const history = [...messages, userMsg]
      .filter((row) => row.role === 'user' || row.role === 'assistant')
      .slice(-8)
      .map((row) => ({ role: row.role, content: row.text || row.verdict || '' }));
    askJevChat({
      messages: history,
      brief: { ...brief, today, reviewItems: queue },
      member: facts,
      reviewItems: queue,
    })
      .then((remote) => {
        const reply = preferDeskReply(local, remote);
        setMessages((curr) => [...curr, {
          id: `a-${Date.now()}`,
          role: 'assistant',
          at: new Date().toISOString(),
          ...reply,
        }]);
      })
      .catch((err) => {
        setError(err?.message || 'Jev no pudo consultar la base.');
        setMessages((curr) => [...curr, {
          id: `a-${Date.now()}`,
          role: 'assistant',
          source: 'libro',
          at: new Date().toISOString(),
          ...(local || {
            verdict: 'No pude consultar la base.',
            text: 'Quedó el libro de esta sesión. Reintentá con el número de socio o la regla.',
            figures: [],
            next: null,
            go: null,
          }),
        }]);
      })
      .finally(() => setBusy(false));
  };

  useEffect(() => {
    const raw = String(seedAsk || '');
    if (!raw || seenFloatAsks.has(raw)) return undefined;
    seenFloatAsks.add(raw);
    const ask = raw.replace(/\n\d+$/, '').trim();
    if (ask) send(ask);
    return undefined;
  }, [seedAsk]);

  useEffect(() => {
    if (!floating || !active) return undefined;
    fieldRef.current?.focus();
    return undefined;
  }, [active, floating]);

  const shownStarters = floating
    ? starters.filter((item) => item.room !== 'manual').slice(0, 4)
    : starters;

  return (
    <section className={floating ? 'jev-desk is-float' : 'jev-desk'} aria-label={isReview ? 'Jev, revisión del club' : 'IA, consulta del club'}>
      <header className="jev-desk-plate">
        <div>
          <p className="jev-desk-kicker">{floating ? 'Chat' : isReview ? 'Revisión' : 'Consulta'}</p>
          <h2 className="jev-desk-name">{floating ? 'IA' : 'Jev'}</h2>
          {floating ? null : (
            <p className="jev-desk-sub">
              {isReview
                ? 'Lee la cola de revisión y el libro de esta sesión. Prioriza y te lleva a la sección.'
                : 'IA lee la base y las reglas del club, y contesta con lo que consultó.'}
            </p>
          )}
        </div>
        <div className="jev-desk-plate-side">
          <p className="jev-desk-live" aria-live="polite">
            <i />
            <span>{busy ? (floating ? 'IA está consultando…' : 'Consultando…') : 'Listo'}</span>
          </p>
          {floating ? (
            <button type="button" className="jev-float-close" onClick={onClose}>
              Cerrar
            </button>
          ) : null}
        </div>
      </header>

      {floating ? null : (
        <div className="jev-desk-board" aria-label="Lectura en vivo">
          {tiles.map((tile) => (
            <JevTile key={tile.label} {...tile} />
          ))}
        </div>
      )}

      <div className="jev-desk-log" ref={scroller}>
        {messages.map((row) => (
          <JevSlip key={row.id} row={row} goToTab={goToTab} />
        ))}
        {busy ? <p className="jev-desk-wait">{floating ? 'IA está cruzando la ficha con las reglas…' : 'Jev está cruzando la ficha con las reglas…'}</p> : null}
      </div>

      <div className="jev-desk-starters">
        {shownStarters.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              if (item.room === 'manual') {
                onOpenManual?.();
                return;
              }
              send(item.ask);
            }}
            disabled={busy && item.room !== 'manual'}
          >
            {item.label}
          </button>
        ))}
      </div>

      <form
        className="jev-desk-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send(input);
        }}
      >
        <label className="jev-desk-field">
          <span>{floating ? 'Preguntale a IA' : 'Consultá el libro'}</span>
          <textarea
            ref={fieldRef}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void send(input);
              }
            }}
            rows={2}
            placeholder={isReview
              ? 'Priorizá, sin identificar, fichas…'
              : 'Número de socio, un recibo, o una regla: mora, adelanto, colonia…'}
            disabled={busy}
          />
        </label>
        <button type="submit" className="jev-desk-send" disabled={busy || !input.trim()}>
          Preguntar
        </button>
      </form>
      {error ? <p className="jev-desk-error">{error}</p> : null}
    </section>
  );
}
