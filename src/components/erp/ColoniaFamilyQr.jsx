import { useState } from 'react';
import { repos } from '../../data/bootstrap';
import MercadoPagoCheckout from '../MercadoPagoCheckout';

const money = new Intl.NumberFormat('es-AR', {style:'currency',currency:'ARS',maximumFractionDigits:2});
const scopeLabels = {plan:'Mes o plan', inscripcion:'Inscripción', todo:'Todos los cargos'};

export default function ColoniaFamilyQr({enrollmentId, scope, onApproved}) {
  const [students,setStudents] = useState(null);
  const [ids,setIds] = useState([]);
  const [order,setOrder] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const total = (students || []).filter(row => ids.includes(row.id))
    .reduce((sum,row) => sum + Math.round(Number(row.amount)*100),0)/100;

  async function load() {
    setBusy(true);
    setError('');
    try {
      const rows = await repos.coloniaFamilyCandidates(enrollmentId,scope);
      setStudents(rows);
      setIds(rows.filter(row => row.id===enrollmentId).map(row => row.id));
    } catch (err) { setError(err.message || 'No se pudieron consultar los saldos.'); }
    finally { setBusy(false); }
  }

  async function prepare() {
    setBusy(true);
    setError('');
    try { setOrder(await repos.coloniaPrepareFamilyQr(ids,scope,total)); }
    catch (err) { setError(err.message || 'No se pudo abrir el cobro familiar.'); }
    finally { setBusy(false); }
  }

  if (order) return <MercadoPagoCheckout kind="colonia" mode="qr" amount={order.amount}
    enrollmentId={order.primaryId} coloniaScope={order.scope} coloniaFamilyId={order.id}
    label={`Generar QR familiar por ${money.format(order.amount)}`} onApproved={onApproved} onFamilyReleased={() => { setOrder(null); void load(); }} />;

  return <div>
    {!students && <button type="button" className="btn" disabled={busy} onClick={load}>Elegir hermanos para un solo QR</button>}
    {students && students.length < 2 && <p>Hay menos de dos alumnos con saldo por este concepto.</p>}
    {students && students.length >= 2 && <fieldset disabled={busy}>
      <legend>{scopeLabels[scope]} de los hermanos seleccionados</legend>
      {students.map(row => <label key={row.id}>
        <input type="checkbox" checked={ids.includes(row.id)} onChange={event =>
          setIds(event.target.checked ? [...ids,row.id] : ids.filter(id => id !== row.id))} />
        {row.name} · {money.format(row.amount)}
      </label>)}
      <button type="button" className="btn primary" disabled={ids.length < 2 || ids.length > 4} onClick={prepare}>
        Preparar cobro familiar · {money.format(total)}
      </button>
    </fieldset>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
