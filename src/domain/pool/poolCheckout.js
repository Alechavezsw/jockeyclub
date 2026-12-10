import { createAccountEntry } from '../accounting/accountEntries';
import { applyEntryToMembers } from '../accounting/memberBalances';
import { todayAR } from '../../lib/arDate';
import {
  journalAccountForPayment,
} from '../members/clubBanks';
import { poolMethodLabel } from './poolAccess';

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/** Reparte el mixto del grupo: cada persona recibe tramos que suman su derecho. */
export function allocatePoolMix(splits, portions) {
  const lines = (splits || [])
    .map((row) => ({
      ...row,
      method: row.method === 'pos' || row.method === 'pago pos' ? 'tarjeta' : row.method,
      amount: roundMoney(row.amount),
    }))
    .filter((row) => row.amount > 0.009);
  const targets = (portions || []).map((value) => roundMoney(value)).filter((value) => value > 0.009);
  const sumLines = roundMoney(lines.reduce((sum, row) => sum + row.amount, 0));
  const sumTargets = roundMoney(targets.reduce((sum, value) => sum + value, 0));
  if (lines.length < 2 || targets.length < 1 || Math.abs(sumLines - sumTargets) > 0.05) {
    throw new Error('La suma del mixto tiene que ser el total del derecho a pileta.');
  }
  const buckets = targets.map(() => []);
  let index = 0;
  let left = lines[0].amount;
  for (let person = 0; person < targets.length; person += 1) {
    let need = targets[person];
    while (need > 0.009 && index < lines.length) {
      const take = roundMoney(Math.min(need, left));
      if (take > 0.009) {
        buckets[person].push({ ...lines[index], amount: take });
        need = roundMoney(need - take);
        left = roundMoney(left - take);
      }
      if (left <= 0.009) {
        index += 1;
        left = lines[index]?.amount || 0;
      }
    }
  }
  return buckets;
}

export function poolSeasonSaleTenders(draft, total) {
  const rows = draft.method === 'mixto' ? draft.splits : [{ ...draft, amount: total }];
  return rows.map(row => {
    const aliases = { pos: 'tarjeta', 'pago pos': 'tarjeta', a_cuenta: 'efectivo' };
    const method = aliases[row.method] || row.method;
    const tender = { method, amount: roundMoney(row.amount) };
    if (['transferencia', 'debito'].includes(method)) tender.bankId = row.bankId || 'macro';
    if (method === 'tarjeta' && row.planId) {
      tender.planId = row.planId;
      if (row.cardFinancing) {
        const { mode, percent, fixedAmount, financingAmount, voucherTotal, receiptVoucher } = row.cardFinancing;
        tender.cardFinancing = { mode, percent, fixedAmount, financingAmount, voucherTotal,
          ...(receiptVoucher != null ? { receiptVoucher } : {}) };
      }
    }
    return tender;
  });
}

export function poolMixLabel(splits) {
  const parts = (splits || [])
    .filter((row) => Number(row?.amount) > 0.009)
    .map((row) => poolMethodLabel(row.method));
  return parts.length ? `Pago mixto (${parts.join(' + ')})` : 'Pago mixto';
}


export const POOL_MP_PENDING = 'El derecho a pileta de Mercado Pago se acredita cuando confirma el pago.';

/**
 * Canon cobrado en caja: cargo + pago en la cuenta del socio (neto 0).
 * No mezcla con deuda de cuota: el saldo no cambia; el extracto sí registra pileta.
 */
export function buildPoolAccountEntries({ entry, member } = {}) {
  const amount = Number(entry?.payment?.amount) || 0;
  const method = entry?.payment?.method || 'efectivo';
  const tenders = method === 'mixto' && Array.isArray(entry?.payment?.splits) && entry.payment.splits.length
    ? entry.payment.splits
      .filter((row) => Number(row?.amount) > 0.009)
      .map((row) => ({ method: row.method, amount: Number(row.amount) || 0 }))
    : [{ method, amount }];
  if (amount <= 0 || method === 'asistencia' || method === 'mercadopago') return [];

  const memberNumber = String(entry?.memberId || member?.memberId || '').replace(/\D/g, '')
    || String(entry?.memberId || member?.memberId || '');
  if (!memberNumber) return [];

  const date = entry?.date || todayAR();
  const baseId = entry?.id || `pool-${Date.now().toString(36)}`;
  const memberName = member?.name || entry?.memberName || '';
  const description = entry?.kind === 'guest'
    ? `Derecho a pileta invitado · ${entry.guestName || 'invitado'}`
    : `Derecho a pileta · ${memberName || 'socio'}`;
  const voucher = String(entry?.cashMovementId || entry?.journalEntryId || entry?.id || '');

  return [
    createAccountEntry({
      id: `${baseId}-cargo`,
      type: 'otro',
      memberNumber,
      memberName,
      value: amount,
      date,
      description,
      source: 'pool_canon',
      voucher,
    }),
    createAccountEntry({
      id: `${baseId}-pago`,
      type: 'pago',
      memberNumber,
      memberName,
      value: amount,
      date,
      description: `Pago ${description}`,
      source: 'pool_canon',
      voucher,
      paymentMethods: tenders,
    }),
  ];
}

/** Anota cargo+pago en extracto y aplica neto 0 al padrón en memoria. */
export function applyPoolAccountPass(members = [], accountEntries = []) {
  const rows = Array.isArray(accountEntries) ? accountEntries : [];
  if (!rows.length) return members || [];
  return rows.reduce((list, row) => applyEntryToMembers(list, row), members || []);
}

/**
 * Canon acreditado en mostrador (efectivo / transferencia / tarjeta / débito):
 * asiento + cargo/pago en la cuenta del socio (sin mover la deuda de cuota).
 * La asistencia no cobra. Mercado Pago lo acredita el webhook.
 */
export async function chargePoolCanon({ entry, member, recordPoolCanon, bankId = null, splits: splitsArg = null }) {
  const amount = Number(entry?.payment?.amount) || 0;
  const rawMethod = String(entry?.payment?.method || 'efectivo').trim().toLowerCase();
  const method = rawMethod === 'pos' || rawMethod === 'pago pos' ? 'tarjeta' : rawMethod;
  const splits = Array.isArray(splitsArg)
    ? splitsArg.filter((row) => Number(row?.amount) > 0.009)
    : [];
  const memberDbId = member?.id || entry?.memberDbId || null;
  if (amount <= 0 || method === 'asistencia') {
    return { ...entry, memberDbId, accountEntries: [] };
  }
  if (method === 'mercadopago') {
    if (entry?.journalEntryId) {
      return { ...entry, memberDbId, accountEntries: entry.accountEntries || [] };
    }
    throw new Error(POOL_MP_PENDING);
  }
  if (typeof recordPoolCanon !== 'function') {
    throw new Error('No se pudo registrar el canon. Reintentá en unos segundos.');
  }
  const who = entry.kind === 'guest'
    ? `${entry.guestName || 'invitado'} (anfitrión ${member?.name || entry.memberName || 'socio'})`
    : (member?.name || entry.memberName || 'socio');
  const concept = `Derecho a pileta — ${who}`;
  if (method === 'mixto') {
    const sum = Math.round(splits.reduce((total, row) => total + Number(row.amount), 0) * 100) / 100;
    if (splits.length < 2 || Math.abs(sum - amount) > 0.05) {
      throw new Error('La suma del mixto tiene que ser el total del derecho a pileta.');
    }
    let journalEntryId = null;
    let cashMovementId = null;
    let bankJournal = null;
    for (const line of splits) {
      const lineMethod = line.method === 'pos' || line.method === 'pago pos' ? 'tarjeta' : line.method;
      if (!['efectivo', 'transferencia', 'tarjeta', 'debito'].includes(lineMethod)) {
        throw new Error('Medio de pago inválido para el derecho a pileta.');
      }
      const lineBank = journalAccountForPayment(lineMethod, line.bankId || bankId);
      const savedLine = await recordPoolCanon({
        amount: line.amount,
        concept,
        memberDbId,
        date: entry.date,
        method: lineMethod,
        bankJournal: lineBank,
      });
      journalEntryId = journalEntryId || savedLine?.journalEntry?.id || null;
      if (lineMethod === 'efectivo' && savedLine?.movement?.id) {
        cashMovementId = savedLine.movement.id;
      } else if (!cashMovementId) {
        cashMovementId = savedLine?.movement?.id || null;
      }
      if (lineMethod !== 'efectivo') bankJournal = lineBank;
    }
    const chargedMix = {
      ...entry,
      memberDbId,
      journalEntryId,
      cashMovementId,
      payment: {
        ...(entry.payment || {}),
        method: 'mixto',
        methodLabel: poolMixLabel(splits),
        bankJournal,
        splits,
      },
    };
    return {
      ...chargedMix,
      accountEntries: buildPoolAccountEntries({ entry: chargedMix, member }),
    };
  }
  const rpcMethod = method === 'a_cuenta' ? 'efectivo' : method;
  if (!['efectivo', 'transferencia', 'tarjeta', 'debito'].includes(rpcMethod)) {
    throw new Error('Medio de pago inválido para el derecho a pileta.');
  }
  const bankJournal = journalAccountForPayment(rpcMethod, bankId);
  const saved = await recordPoolCanon({
    amount,
    concept,
    memberDbId,
    date: entry.date,
    method: rpcMethod,
    bankJournal,
  });
  const charged = {
    ...entry,
    memberDbId,
    journalEntryId: saved?.journalEntry?.id || null,
    cashMovementId: saved?.movement?.id || null,
    payment: {
      ...(entry.payment || {}),
      method,
      methodLabel: poolMethodLabel(method),
      bankJournal: (rpcMethod === 'transferencia' || rpcMethod === 'debito' || rpcMethod === 'tarjeta')
        ? bankJournal
        : null,
    },
  };
  return {
    ...charged,
    accountEntries: buildPoolAccountEntries({ entry: charged, member }),
  };
}

export function withChargedPoolEntry(accesses, entry, charged) {
  return [charged, ...(accesses || []).filter((row) => row !== entry && row.id !== entry.id)];
}
