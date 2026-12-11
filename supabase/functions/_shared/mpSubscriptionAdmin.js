const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIONS = new Set(['subscription_inspect', 'subscription_reconcile']);

/** Preparación administrativa de una adhesión para el único mes social impago. */
export function subscriptionPreparationQuote({ member, tariffs, periods, ledger, covered, period }) {
  if (!member || member.status !== 'active') throw new Error('La ficha no está activa.');
  const titular = String(member.meta?.familyPrincipalNumber || '').trim();
  if (titular && titular !== String(member.member_number)) throw new Error('La cuota social corresponde al titular del grupo.');
  if (covered !== false) throw new Error('El mes ya está cubierto o no se pudo comprobar. Revisá el inicio antes de activar el débito.');
  const tier = Array.isArray(tariffs) && tariffs.find(row => row.id === member.tier && row.isActive === true);
  const amount = Math.round(Number(tier?.monthlyDues) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('No hay una tarifa social vigente para esta categoría.');
  const open = (periods || []).filter(row => Number(row.capital_open) > 0.009);
  const pending = (ledger || []).filter(row => Number(row.pending) > 0.009);
  if (open.length !== 1 || String(open[0].due_on).slice(0, 7) !== period
    || Math.abs(Number(open[0].capital_open) - amount) > 0.009
    || Math.abs(Number(member.outstanding_balance) - amount) > 0.009
    || !pending.length || pending.some(row => String(row.line_date).slice(0, 7) !== period
      || /tenis|colonia|pileta|pagar[eé]|convenio/i.test(String(row.type_label || '')))
    || Math.abs(pending.reduce((sum, row) => sum + Number(row.pending), 0) - amount) > 0.009) {
    throw new Error('La preparación requiere una única cuota social completa del mes. Revisá los períodos y el saldo.');
  }
  return { amount, period, dueOn: String(open[0].due_on).slice(0, 10) };
}

/** Las acciones administrativas no reciben importes ni estados del cliente. */
export function subscriptionAdminRequest(body = {}) {
  const action = String(body.action || '');
  if (!ACTIONS.has(action)) throw new Error('Acción de suscripciones inválida.');
  const ids = body.intentIds ?? [];
  if (!Array.isArray(ids) || ids.length > 50 || ids.some(id => typeof id !== 'string' || !UUID.test(id))) {
    throw new Error('Seleccioná hasta 50 suscripciones válidas.');
  }
  const intentIds = [...new Set(ids.map(id => id.toLowerCase()))];
  if (action === 'subscription_reconcile' && !intentIds.length) {
    throw new Error('Seleccioná las suscripciones que querés conciliar.');
  }
  const period = body.period == null ? undefined : String(body.period);
  if (period !== undefined && !/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/.test(period)) {
    throw new Error('El período debe tener formato AAAA-MM.');
  }
  return { action, intentIds, period };
}

/** Consultar requiere personal; acreditar requiere además permiso de cobranza. */
export function subscriptionAdminAllowed(action, { staff = false, collect = false } = {}) {
  return ACTIONS.has(action) && staff === true && (action === 'subscription_inspect' || collect === true);
}
