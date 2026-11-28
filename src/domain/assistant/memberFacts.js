/**
 * Ficha explicada: lo que las reglas del club dicen de UN socio hoy.
 * Jev la usa para contestar «por qué no puede…» sin adivinar: son las mismas
 * funciones que usan la caja, la puerta y la pileta.
 */

import {
  duesChargeBreakdown,
  duesDueDayForMember,
  getOverdueMembers,
  isAmetDuesMember,
  isDuesExemptMember,
  isMemberBillingActive,
  monthsBehindOnDues,
  formatMonthsBehind,
  overdueSocialMonths,
  quotaHeadline,
} from '../members/dues';
import { familyPrincipalOf, isFamilyDependent, memberNumberOf } from '../members/households';
import { memberHasPortalAccess } from '../members/memberAdminActions';
import { getTierDisplayName } from '../members/tiers';
import { mergePoolSettings } from '../pool/poolAccess';
import { clubEntryGate, piletaPayAccess } from '../pool/seasonDuesGate';
import { isOperationalMember } from '../members/operationalVisibility';

function fold(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function digitsOf(value) {
  return String(value || '').replace(/\D/g, '');
}

function asDay(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  const raw = String(value || '').slice(0, 10);
  const d = new Date(`${raw}T12:00:00`);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

const STATUS_LABEL = {
  active: 'activa',
  suspended: 'suspendida',
  inactive: 'dada de baja',
  pending: 'pendiente de aprobación',
};

/** Palabras que dicen «hablo de un socio», para no confundir un año o un monto con un número de socio. */
const NUMBER_CUE = /\b(?:socio|socia|ficha|numero|n|nro|dni|documento|credencial|carnet)\b\D{0,4}(\d{3,9})/;

/**
 * Busca al socio del que habla la pregunta. Devuelve null si no hay uno solo claro:
 * mejor no contestar de un socio que contestar del equivocado.
 */
export function findMemberInQuery(query = '', members = []) {
  const text = fold(query);
  if (!text || !members?.length) return null;

  const cue = text.match(NUMBER_CUE);
  const lone = /^\d{3,9}$/.test(text) ? text : null;
  const wanted = cue?.[1] || lone;
  if (wanted) {
    const hits = members.filter((member) => (
      memberNumberOf(member) === wanted || digitsOf(member?.documentNumber) === wanted
    ));
    return hits.length === 1 ? hits[0] : null;
  }

  const tokens = new Set(text.split(' ').filter((token) => token.length >= 3));
  if (tokens.size < 2) return null;
  let best = null;
  let bestScore = 0;
  let tie = false;
  for (const member of members) {
    const nameTokens = fold(member?.name || member?.fullName).split(' ').filter((token) => token.length >= 3);
    if (nameTokens.length < 2) continue;
    const hits = nameTokens.filter((token) => tokens.has(token)).length;
    if (hits < 2 || hits < Math.min(2, nameTokens.length)) continue;
    if (hits > bestScore) {
      best = member;
      bestScore = hits;
      tie = false;
    } else if (hits === bestScore) {
      tie = true;
    }
  }
  return best && !tie ? best : null;
}

/** Si el apellido coincide con varios, no se elige uno. */
export function memberChoices(query = '', members = [], limit = 4) {
  const unique = findMemberInQuery(query, members);
  if (unique) return [unique];
  const stop = new Set([
    'abrime', 'abri', 'abrir', 'abreme', 'llevame', 'lleva', 'mostrame', 'mostra', 'anda',
    'ficha', 'socio', 'socia', 'cobrale', 'cobrar', 'cobro', 'para', 'con', 'del', 'las', 'los',
  ]);
  const text = fold(query);
  const tokens = text.split(' ').filter((token) => token.length >= 3 && !stop.has(token) && !/^\d+$/.test(token));
  if (!tokens.length || !members?.length) return [];
  const hits = [];
  for (const member of members) {
    const name = fold(member?.name || member?.fullName);
    if (!name || !tokens.every((token) => name.includes(token))) continue;
    hits.push(member);
    if (hits.length > limit) break;
  }
  return hits;
}

export function memberFacts(member, { today = new Date(), poolSettings = {}, members = [] } = {}) {
  if (!member) return null;
  const when = asDay(today);
  const settings = mergePoolSettings(poolSettings);
  const status = String(member.status || 'active').toLowerCase();
  const exempt = isDuesExemptMember(member);
  const dependent = isFamilyDependent(member);
  const amet = isAmetDuesMember(member);
  const billing = isMemberBillingActive(member) && !exempt && !dependent;
  const saldo = Number(member.outstandingBalance) || 0;
  const headline = quotaHeadline(member);

  const monthsBehind = billing
    ? monthsBehindOnDues({
      lastPaymentDate: member.lastPaymentDate,
      nextDueDate: member.nextDueDate,
      today: when,
      member,
    })
    : 0;
  const overdueMonths = billing ? overdueSocialMonths(member, when) : [];
  const overdueCapital = overdueMonths.reduce((sum, row) => sum + (Number(row.capital) || 0), 0);
  const inMora = billing && getOverdueMembers([member], when).length > 0;
  const split = billing && (saldo > 0 || inMora)
    ? duesChargeBreakdown(member, { paidOn: when })
    : null;

  const entry = clubEntryGate(member, { today: when, settings, members });
  const gate = entry.season;
  const operational = isOperationalMember(member, when);
  const entryBlocked = !operational || entry.blocked;
  const entryReason = !operational
    ? `cuenta ${STATUS_LABEL[status] || status}`
    : (entry.blocked ? entry.reason : '');
  const pool = piletaPayAccess(member, { today: when, settings, members });

  let titularNumber = null;
  let titularName = null;
  if (dependent) {
    titularNumber = familyPrincipalOf(member);
    const titular = (members || []).find((row) => memberNumberOf(row) === titularNumber);
    titularName = titular?.name || null;
  }

  return {
    number: memberNumberOf(member),
    name: member.name || member.fullName || '',
    tier: getTierDisplayName(member.tier),
    status,
    statusLabel: STATUS_LABEL[status] || status,
    exempt,
    dependent,
    titularNumber,
    titularName,
    amet,
    dueDay: duesDueDayForMember(member),
    billing,
    quota: headline.title,
    quotaHint: headline.hint || '',
    saldo,
    monthsBehind,
    monthsBehindLabel: formatMonthsBehind(monthsBehind),
    inMora,
    nextDueDate: member.nextDueDate || null,
    charge: split
      ? { quota: split.quota, surcharge: split.surcharge, total: split.total }
      : null,
    canEnterToday: !entryBlocked,
    entryReason,
    inPoolSeason: gate.inSeason,
    canPayPool: pool.canPay,
    poolReason: pool.canPay ? '' : pool.detail,
    hasPortal: memberHasPortalAccess(member),
    overdueCapital,
    notice: balanceNotice({ saldo, inMora, exempt, dependent, billing, overdueCapital, monthsBehind }),
  };
}

function pesos(value) {
  return `$ ${Math.abs(Math.round(Number(value) || 0)).toLocaleString('es-AR')}`;
}

function saldoFigure(saldo) {
  return { label: 'Saldo', value: pesos(saldo) };
}

/** Etiqueta solo si pagó de más, o si el número no cierra. */
function balanceNotice({ saldo, inMora, exempt, dependent, billing, overdueCapital = 0, monthsBehind = 0 }) {
  const n = Math.round(Number(saldo) || 0);
  const expected = Math.round(Number(overdueCapital) || 0);
  if (exempt || dependent) {
    if (n === 0) return null;
    return {
      kind: 'error',
      label: 'Error',
      value: pesos(n),
      tone: 'error',
      sentence: dependent
        ? `Figura ${pesos(n)} en el adherente. La cuenta es del titular.`
        : `Figura un saldo de ${pesos(n)} y esta categoría no abona cuota.`,
    };
  }
  if (n < 0 && inMora) {
    return {
      kind: 'error',
      label: 'Error',
      value: pesos(n),
      tone: 'error',
      sentence: `Figura ${pesos(n)} a favor y sigue en mora.`,
    };
  }
  if (n < 0 && billing) {
    return {
      kind: 'overpay',
      label: 'De más',
      value: pesos(n),
      tone: 'credit',
      sentence: `Pagó de más: ${pesos(n)} a favor.`,
    };
  }
  // Ficha con atraso pero saldo menor que las cuotas vencidas (faltó liquidar/imputar un mes).
  if (billing && monthsBehind > 0 && expected > 0 && n + 1 < expected) {
    return {
      kind: 'short',
      label: 'Saldo corto',
      value: pesos(n),
      tone: 'error',
      sentence: `Saldo en ficha ${pesos(n)}, pero las cuotas vencidas suman ${pesos(expected)}. Falta imputar liquidación o corregir la ficha.`,
    };
  }
  return null;
}

function saldoSentence(facts) {
  if (facts.notice) return facts.notice.sentence;
  if (facts.inMora) {
    return `Está en mora${facts.monthsBehindLabel ? ` (${facts.monthsBehindLabel})` : ''} y debe ${pesos(facts.saldo)}.`;
  }
  return `No está en mora. Saldo ${pesos(facts.saldo)}.`;
}

/** Líneas para el prompt de Gemini. Sin DNI, teléfono ni domicilio. */
export function memberFactsForPrompt(facts) {
  if (!facts) return '';
  const lines = [
    `Socio Nº ${facts.number} · ${facts.name} · categoría ${facts.tier} · cuenta ${facts.statusLabel}.`,
    facts.dependent
      ? `Es ADHERENTE: la cuenta, el pago y las reservas son del titular${facts.titularNumber ? ` (Nº ${facts.titularNumber}${facts.titularName ? ` · ${facts.titularName}` : ''})` : ''}.`
      : 'Es titular: lleva su propia cuenta.',
  ];
  if (facts.notice && (facts.exempt || facts.dependent)) lines.push(facts.notice.sentence);
  if (facts.exempt) {
    lines.push('Es EXENTO (vitalicio, fundador o comisión): no abona cuota, no entra en mora, no recibe avisos ni paga con Mercado Pago.');
  } else if (facts.billing) {
    lines.push(`Cuota: ${facts.quota}. Vence el día ${facts.dueDay}${facts.amet ? ' (AMET: sin recargo, el 2,5 % es tarifa)' : ''}.`);
    lines.push(facts.notice
      ? facts.notice.sentence
      : facts.inMora
        ? `EN MORA${facts.monthsBehindLabel ? `: ${facts.monthsBehindLabel}` : ''}. Saldo en ficha ${pesos(facts.saldo)}.`
        : `No está en mora. Saldo en ficha ${pesos(facts.saldo)}.`);
    if (facts.charge && !facts.notice) {
      lines.push(`A cobrar hoy: cuota ${pesos(facts.charge.quota)} + recargo ${pesos(facts.charge.surcharge)} = ${pesos(facts.charge.total)}.`);
    }
  } else if (!facts.dependent) {
    lines.push(`Cuota: ${facts.quota}${facts.quotaHint ? ` (${facts.quotaHint})` : ''}.`);
  }
  lines.push(facts.canEnterToday
    ? `Puerta hoy: puede ingresar${facts.saldo > 0 && !facts.exempt ? ' (solo mes corriente pendiente; meses anteriores sí bloquean)' : ''}.`
    : `Puerta hoy: NO ingresa (${facts.entryReason}).`);
  lines.push(facts.canPayPool
    ? 'Pileta: puede pagar.'
    : `Pileta: NO puede pagar (${facts.poolReason}).`);
  lines.push(facts.hasPortal ? 'Tiene usuario del portal.' : 'Todavía no tiene usuario del portal.');
  return lines.join('\n');
}

/** Dictamen local (sin Gemini): las mismas reglas, dichas en corto. */
export function memberInsight(facts) {
  if (!facts) return null;
  const parts = [];
  parts.push(`${facts.name}, categoría ${facts.tier}, cuenta ${facts.statusLabel}.`);
  if (facts.dependent) {
    parts.push(`Es adherente: paga y reserva el titular${facts.titularNumber ? ` (Nº ${facts.titularNumber}${facts.titularName ? ` · ${facts.titularName}` : ''})` : ''}.`);
    if (facts.notice) parts.push(facts.notice.sentence);
  } else if (facts.exempt) {
    parts.push('No abona cuota (vitalicio, fundador o comisión): no hay mora, ni avisos, ni Mercado Pago.');
    if (facts.notice) parts.push(facts.notice.sentence);
  } else if (facts.billing) {
    parts.push(saldoSentence(facts));
    parts.push(`Vence el día ${facts.dueDay}${facts.amet ? ' (AMET, sin recargo)' : ''}.`);
    if (facts.charge?.surcharge > 0 && facts.notice?.kind !== 'overpay' && !(facts.saldo < 0)) {
      parts.push(`Hoy se cobra ${pesos(facts.charge.quota)} de cuota más ${pesos(facts.charge.surcharge)} de recargo (total ${pesos(facts.charge.total)}).`);
    }
  } else {
    parts.push(`${facts.quota}${facts.quotaHint ? `: ${facts.quotaHint}` : ''}.`);
  }
  parts.push(facts.canEnterToday
    ? 'Hoy puede ingresar.'
    : `Hoy no ingresa: ${facts.entryReason}.`);
  parts.push(facts.canPayPool ? 'Puede pagar pileta.' : `No puede pagar pileta: ${facts.poolReason}.`);

  const verdict = facts.exempt
    ? `Nº ${facts.number} no abona cuota.`
    : facts.dependent
      ? `Nº ${facts.number} es adherente: su cuenta es del titular.`
      : facts.inMora
        ? `Nº ${facts.number} está en mora.`
        : facts.status !== 'active'
          ? `Nº ${facts.number} tiene la cuenta ${facts.statusLabel}.`
          : `Nº ${facts.number} está al día.`;

  return {
    verdict,
    text: parts.join(' '),
    figures: [
      facts.notice
        ? { label: facts.notice.label, value: facts.notice.value, tone: facts.notice.tone }
        : saldoFigure(facts.saldo),
      facts.billing ? { label: 'Vence', value: `día ${facts.dueDay}` } : null,
      facts.monthsBehind > 0 ? { label: 'Atraso', value: facts.monthsBehindLabel } : null,
    ].filter(Boolean),
    next: facts.inMora
      ? 'Se regulariza cobrando en la ficha. El recargo se cobra siempre.'
      : null,
    go: 'members',
  };
}
