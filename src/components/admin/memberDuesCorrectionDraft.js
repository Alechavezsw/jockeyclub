import { todayISODateAR } from '../../lib/arDate';

/** Pesos escritos en formato argentino; los puntos de miles no cambian la escala. */
export function correctionAmount(value, { allowNegative = false } = {}) {
  const raw = String(value ?? '').trim().replace(/^\$\s*/, '').replace(/\s/g, '');
  if (!raw) return null;
  const sign = allowNegative ? '-?' : '';
  let normalized;
  if (new RegExp(`^${sign}\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?$`).test(raw)) {
    normalized = raw.replace(/\./g, '').replace(',', '.');
  } else if (new RegExp(`^${sign}\\d+(?:[,.]\\d{1,2})?$`).test(raw)) {
    normalized = raw.replace(',', '.');
  } else return null;
  const number = Number(normalized);
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : null;
}

export function correctionMonthRange(from, through = from, today = todayISODateAR(), dueDay = 10) {
  const valid = value => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value));
  if (!valid(from) || !valid(through) || from > through) throw new Error('Elegí un rango de meses válido.');
  if (through > today.slice(0, 7)) throw new Error('La corrección solo incluye meses que ya comenzaron.');
  const [year, month] = from.split('-').map(Number);
  const [endYear, endMonth] = through.split('-').map(Number);
  const start = year * 12 + month - 1;
  const end = endYear * 12 + endMonth - 1;
  if (end - start >= 120) throw new Error('Seleccioná hasta 120 meses por corrección.');
  return Array.from({ length: end - start + 1 }, (_, index) => {
    const value = start + index;
    return `${Math.floor(value / 12)}-${String(value % 12 + 1).padStart(2, '0')}-${Number(dueDay) === 18 ? '18' : '10'}`;
  });
}

export function correctionDraftFromState(state, initial = {}) {
  const covered = new Set((state.coveredDueOns || []).map(dueOn => dueOn.slice(0, 7)));
  const dueFor = value => (state.periods || []).find(row => row.dueOn.slice(0, 7) === value.slice(0, 7))?.dueOn
    || `${value.slice(0, 7)}-${Number(state.dueDay) === 18 ? '18' : '10'}`;
  const changes = new Map((initial.periods || []).map(row => [dueFor(row.dueOn), row]));
  const rows = (state.periods || []).flatMap(period => {
    if (!period.dueOn || period.dueOn <= '1900-01-10') return [];
    const open = Number(period.capitalOpen ?? period.capital_open ?? period.capital) || 0;
    if (open <= 0 && !changes.has(period.dueOn)) return [];
    const change = changes.get(period.dueOn);
    changes.delete(period.dueOn);
    return [{
      dueOn: period.dueOn, originalCapital: open, capital: String(change?.capital ?? open),
      amountMode: change?.amountMode || period.amountMode || 'tariff',
      action: change?.action || 'keep', existing: true,
      covered: Boolean(period.covered || covered.has(period.dueOn.slice(0, 7))),
    }];
  });
  for (const [dueOn, change] of changes) rows.push({
    dueOn, originalCapital: 0, capital: String(change.capital ?? ''),
    amountMode: change.amountMode || 'fixed', action: change.action, existing: false,
    covered: covered.has(dueOn.slice(0, 7)),
  });
  let plan = initial.paymentPlan || { action: 'keep', value: null };
  if (plan.action === 'replace' && plan.value) {
    const current = new Map((state.paymentPlan?.installments || []).map(row => [row.dueOn.slice(0, 7), row]));
    plan = { ...plan, value: { ...plan.value, installments: (plan.value.installments || []).map(installment => ({
      ...installment, dueOn: installment.linkedToDues === false ? installment.dueOn : dueFor(installment.dueOn),
      paid: Number(current.get(installment.dueOn.slice(0, 7))?.paid) || 0,
    })) } };
    for (const installment of plan.value.installments || []) {
      if (installment.linkedToDues === false) continue;
      if (installment.dueOn.slice(0, 7) > todayISODateAR().slice(0, 7)) continue;
      const remaining = Math.max(0, Number(installment.payable) - installment.paid);
      if (!(remaining > 0)) continue;
      const row = rows.find(item => item.dueOn === installment.dueOn);
      if (row) Object.assign(row, { action: 'set', capital: String(remaining), amountMode: 'fixed' });
      else rows.push({ dueOn: installment.dueOn, capital: String(remaining), originalCapital: 0,
        amountMode: 'fixed', action: 'set', existing: false, covered: covered.has(installment.dueOn.slice(0, 7)) });
    }
  }
  return {
    rows: rows.sort((a, b) => a.dueOn.localeCompare(b.dueOn)), reason: initial.reason || '',
    setBalance: initial.targetBalance != null,
    targetBalance: String(initial.targetBalance ?? state.balance ?? ''),
    replaceFrozen: Boolean(initial.replaceFrozen),
    transfers: Object.fromEntries((initial.unallocatedTransfers || []).map(row => [row.lineId, String(row.amount)])),
    paymentPlan: plan,
  };
}

export function correctionChangesFromDraft(draft, state) {
  const reason = draft.reason.trim();
  if (reason.length < 8) throw new Error('Escribí el motivo de la corrección (mínimo 8 caracteres).');
  if (reason.length > 1000) throw new Error('El motivo de la corrección admite hasta 1000 caracteres.');
  const periods = draft.rows.filter(row => row.action !== 'keep').map(row => {
    if (row.action === 'remove') return { dueOn: row.dueOn, action: 'remove' };
    if (row.covered) throw new Error('Un mes saldado no puede volver a agregarse como deuda.');
    const capital = correctionAmount(row.capital);
    if (!(capital > 0)) throw new Error('Cada mes pendiente necesita un importe válido mayor a cero.');
    return { dueOn: row.dueOn, action: 'set', capital, amountMode: row.amountMode };
  });
  let targetBalance = null;
  if (draft.setBalance) {
    if (!state.permissions?.canSetBalance) throw new Error('Tu perfil no puede modificar el saldo de la cuenta.');
    targetBalance = correctionAmount(draft.targetBalance, { allowNegative: true });
    if (targetBalance == null) throw new Error('Ingresá un saldo final válido.');
  }
  const unallocatedTransfers = Object.entries(draft.transfers).map(([lineId, raw]) => {
    const amount = correctionAmount(raw);
    const line = (state.unallocatedLines || []).find(row => (row.lineId || row.id) === lineId);
    if (!(amount > 0) || !line || amount > Number(line.pending ?? line.amount)) {
      throw new Error('El importe a distribuir debe estar disponible en el saldo seleccionado.');
    }
    return { lineId, amount };
  });
  if (!periods.length && targetBalance == null && !unallocatedTransfers.length
    && draft.paymentPlan.action === 'keep' && !draft.replaceFrozen) {
    throw new Error('Indicá al menos una corrección para revisar.');
  }
  return {
    version: 1, reason, periods,
    coveredDueOns: periods.filter(row => row.action === 'remove').map(row => row.dueOn),
    targetBalance, unallocatedTransfers, paymentPlan: draft.paymentPlan,
    replaceFrozen: draft.replaceFrozen,
  };
}
