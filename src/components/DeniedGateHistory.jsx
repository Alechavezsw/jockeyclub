import { useEffect, useMemo, useState } from 'react';
import { dedupeAccessLogs, filterAccessLogs } from '../domain/credentials/accessLog';
import { isOperationalMember } from '../domain/members/operationalVisibility';
import { clubEntryGate } from '../domain/pool/seasonDuesGate';
import { hydrateGateMember } from '../data/gateStanding';
import { listDeniedGateLogs } from '../data/repos/access';
import { todayISODateAR } from '../lib/arDate';
import { isSupabaseConfigured } from '../lib/supabase';
import '../styles/deniedGateHistory.css';

function Denial({ log, members, onOpenMember }) {
  const [checking, setChecking] = useState(false);
  const [standing, setStanding] = useState('');
  const identified = log.memberId && log.group !== 'Invitado' && /^Acceso denegado/i.test(log.activity);
  const check = async () => {
    setChecking(true);
    try {
      const { member, gateMembers } = await hydrateGateMember({ memberId: log.memberId }, members);
      if (!member) setStanding('No se encontró la ficha actual.');
      else if (!isOperationalMember(member)) setStanding('La ficha sigue sin habilitación para ingresar.');
      else {
        const gate = clubEntryGate(member, { members: gateMembers, allowIndividualAdmissionException: true });
        setStanding(gate.blocked ? gate.reason : gate.admissionException ? 'Ingreso autorizado individualmente. La deuda sigue vigente. Puede volver a presentar la credencial.' : 'Habilitado por cuota social. Puede volver a presentar la credencial.');
      }
    } catch {
      setStanding('No se pudo verificar la cuenta actual. Volvé a consultar.');
    } finally {
      setChecking(false);
    }
  };
  return (
    <li>
      <strong>{log.time?.slice(0, 8)} · {log.memberName || 'Sin identificar'}</strong>
      {log.memberId && <span> · Nº {log.memberId}</span>}
      <div>{log.activity} · {log.notes || 'Sin detalle adicional'}</div>
      {log.operator && <div>Operador: {log.operator}</div>}
      {identified && (
        <button type="button" className="btn btn-secondary btn-sm" disabled={checking} onClick={check}>
          {checking ? 'Consultando…' : 'Verificar estado actual'}
        </button>
      )}
      {identified && onOpenMember && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpenMember(log.memberId)}>Abrir ficha</button>
      )}
      {standing && <p role="status">{standing}</p>}
    </li>
  );
}

function History({ entryLogs, members, onOpenMember }) {
  const [day, setDay] = useState(todayISODateAR);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(12);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!isSupabaseConfigured || !day) return undefined;
    let active = true;
    listDeniedGateLogs(day).then(rows => {
      if (active) setResult({ day, refresh, rows });
    }, () => {
      if (active) setResult({ day, refresh, rows: [], error: true });
    });
    return () => { active = false; };
  }, [day, refresh]);
  const current = result?.day === day && result.refresh === refresh ? result : null;
  const logs = useMemo(() => {
    if (!day) return [];
    const rows = [...(current?.rows || []), ...entryLogs];
    return filterAccessLogs(dedupeAccessLogs(rows), { day, status: 'denied', query });
  }, [current, entryLogs, day, query]);
  return (
    <div className="gate-denials">
      <label>Fecha de la lectura
        <input className="form-input" type="date" value={day} max={todayISODateAR()}
          onChange={e => { setDay(e.target.value); setLimit(12); }} />
      </label>
      <label>Buscar en los rechazos del día
        <input className="form-input" type="search" placeholder="Nombre, número o motivo" value={query}
          onChange={e => { setQuery(e.target.value); setLimit(12); }} />
      </label>
      {isSupabaseConfigured && day && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRefresh(n => n + 1)}>Actualizar historial</button>}
      {!day ? <p>Elegí una fecha.</p>
        : isSupabaseConfigured && !current ? <p role="status">Consultando el historial…</p>
          : current?.error ? <p role="alert">No se pudo cargar el historial completo. Volvé a actualizar.</p>
            : <p role="status">{logs.length ? `Registros encontrados: ${logs.length}` : 'Sin rechazos para esta búsqueda.'}</p>}
      <ul>{logs.slice(0, limit).map(log => <Denial key={log.clientId || log.id} log={log} members={members} onOpenMember={onOpenMember} />)}</ul>
      {logs.length > limit && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setLimit(n => n + 12)}>Ver más rechazos</button>}
    </div>
  );
}

export default function DeniedGateHistory({ entryLogs = [], members = [], onOpenMember }) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button className="btn btn-secondary btn-sm" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        Revisar accesos denegados
      </button>
      {open && <History entryLogs={entryLogs} members={members} onOpenMember={onOpenMember} />}
    </section>
  );
}
