/** Reglas de reserva tal como están configuradas en Lila para cada espacio. */

import { money } from '../money.js';
import { findTier } from '../members/tiers.js';
import { isActivityOnlyMember, isColoniaGuestMember, isCommissionMember } from '../members/dues.js';
import { memberMayOperateAccount } from '../members/households.js';
import { todayISODateAR } from '../../lib/arDate.js';
import { facilityDayTaken, hasReservationConflict } from './conflicts.js';
import { isRealBookableSpace } from './facilities.js';

/** Seña obligatoria de toda reserva, salvo Salón Anhelo: ahí se paga el total. */
export const RESERVATION_DEPOSIT_RATE = 0.5;
/** Salón Anhelo: alquiler fijo. Se reserva solo si se paga el 100 %. */
export const ANHELO_RENTAL_PRICE = 200000;

export function isAnheloSpace(value) {
  if (!value || typeof value !== 'object') return false;
  const id = String(value.id || value.facilityId || value.facility_id || '').toLowerCase();
  const name = String(value.name || value.facilityName || value.facility_name || '').toLowerCase();
  return id === 'salon_anhelo' || name.includes('anhelo');
}

/**
 * Comisión no paga canon de alquiler de salones ni Espacio Verde: reserva a costo 0.
 * Canchas / pileta siguen con su precio.
 */
export function memberWaivesSalonRental(member, facility) {
  return Boolean(member && isCommissionMember(member) && isRealBookableSpace(facility));
}

/** Precio total del alquiler (catálogo o monto ya cargado). */
export function reservationTotalPrice(facilityOrAmount, reservation = null) {
  if (reservation != null) {
    for (const key of ['estimatedPrice', 'amount', 'price', 'total', 'fee']) {
      if (reservation[key] == null || reservation[key] === '') continue;
      const fromRow = Number(reservation[key]);
      if (Number.isFinite(fromRow) && fromRow >= 0) return Math.round(fromRow * 100) / 100;
    }
  }
  if (isAnheloSpace(facilityOrAmount)) return ANHELO_RENTAL_PRICE;
  if (typeof facilityOrAmount === 'number' || typeof facilityOrAmount === 'string') {
    const n = Number(facilityOrAmount);
    return Number.isFinite(n) && n > 0 ? money(n) : 0;
  }
  const fromFacility = Number(facilityOrAmount?.defaultPrice);
  return Number.isFinite(fromFacility) && fromFacility > 0 ? money(fromFacility) : 0;
}

/**
 * Precio a aplicar al socio: 0 si es comisión y el espacio es salón / Espacio Verde;
 * si no, el catálogo / la fila de reserva.
 */
export function reservationPriceForMember(facilityOrAmount, member, reservation = null) {
  if (memberWaivesSalonRental(member, facilityOrAmount)) return 0;
  return reservationTotalPrice(facilityOrAmount, reservation);
}

/** Seña 50 %. Salón Anhelo: el 100 % del alquiler. Sin total → 0. */
export function reservationDepositAmount(totalOrFacility, reservation = null) {
  const total = reservationTotalPrice(totalOrFacility, reservation);
  if (!(total > 0)) return 0;
  if (isAnheloSpace(totalOrFacility) || isAnheloSpace(reservation)) return total;
  return Math.round(total * RESERVATION_DEPOSIT_RATE);
}

/** Saldo del alquiler después de la seña. */
export function reservationBalanceAfterDeposit(totalOrFacility, reservation = null) {
  const total = reservationTotalPrice(totalOrFacility, reservation);
  return Math.max(0, total - reservationDepositAmount(totalOrFacility, reservation));
}

/** Lo ya cobrado de esta reserva: total, seña cargada o nada. */
export function reservationCollectedAmount(reservation) {
  const total = reservationTotalPrice(null, reservation);
  if (!(total > 0)) return 0;
  const charged = Number(reservation?.chargedPrice);
  if (Number.isFinite(charged) && Math.round(charged * 100) >= Math.round(total * 100)) return total;
  if (reservation?.paidInFull === true) return total;
  if (/Pago:\s*total alquiler/i.test(String(reservation?.notes || ''))) return total;
  if (Number.isFinite(charged) && charged > 0) return Math.min(total, Math.round(charged * 100) / 100);
  const deposit = Number(reservation?.depositAmount);
  const method = String(reservation?.paymentMethod || '').trim().toLowerCase();
  if (!['', 'cuenta', 'cuenta_corriente'].includes(method) && Number.isFinite(deposit) && deposit > 0) {
    return Math.min(total, Math.round(deposit * 100) / 100);
  }
  return 0;
}

/** Lo que falta para dejar el alquiler saldado. */
export function reservationOpenBalance(reservation) {
  const total = reservationTotalPrice(null, reservation);
  return Math.max(0, Math.round((total - reservationCollectedAmount(reservation)) * 100) / 100);
}

export function addDaysIso(iso, days) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  if (!y || !m || !d) return '';
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + Number(days || 0));
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function facilityTurns(facility) {
  const turns = facility?.turns?.length ? facility.turns : (facility?.slots || []).map(time => ({ time }));
  const duration = Math.round((Number(facility?.rules?.slotDurationHours) || 1.5) * 60);
  return turns.map(turn => {
    const [hour, minute] = turn.time.split(':').map(Number);
    const end = (hour * 60 + minute + duration) % 1440;
    const endTime = turn.endTime || [Math.floor(end / 60), end % 60].map(n => String(n).padStart(2, '0')).join(':');
    return { time: turn.time, endTime, label: turn.label || turn.time, openDay: turn.openDay === true,
      endsNextDay: turn.endsNextDay === true || endTime <= turn.time };
  });
}

export function turnByTime(facility, time) {
  return facilityTurns(facility).find((turn) => turn.time === time) || null;
}

export function reservationCreateStatus(facility) {
  return facility?.rules?.createStatus === 'pending' ? 'pending' : 'confirmed';
}

export function facilityChargesCurrentAccount(facility) {
  return facility?.accounting?.autoCharge !== false;
}

/** Espacios con precio: misma seña 50 % (Mercado Pago o transferencia). */
export function facilityOffersPaymentButton(facility) {
  if (reservationTotalPrice(facility) > 0) return true;
  return Boolean(facility?.accounting?.paymentButton);
}

export function guestCap(facility) {
  const maxGuests = Number(facility?.guests?.maxGuests);
  if (maxGuests > 0) return maxGuests;
  const fromCapacity = Number(String(facility?.capacity || '').replace(/\D/g, ''));
  if (fromCapacity > 0) return fromCapacity;
  return Number(facility?.guestLimit) || 0;
}

export function latestBookableIso(todayIso, facilities = []) {
  const days = (facilities || [])
    .map((facility) => Number(facility?.rules?.advanceDays) || 0)
    .filter((n) => n > 0);
  const max = days.length ? Math.max(...days) : 90;
  return addDaysIso(todayIso, max);
}

function turnStart(day, time) {
  const [y, m, d] = String(day).split('-').map(Number);
  const [hh, mm] = String(time).split(':').map(Number);
  if (!y || !m || !d || !Number.isFinite(hh)) return null;
  return new Date(y, m - 1, d, hh, Number.isFinite(mm) ? mm : 0, 0, 0);
}

/** Fin del turno; si endsNextDay o endTime < start, cae al día siguiente. */
export function turnEndAt(day, turn) {
  if (!turn) return null;
  const end = turnStart(day, turn.endTime || turn.time);
  const start = turnStart(day, turn.time);
  if (!end || !start) return end;
  const overnight = turn.endsNextDay === true
    || (parseInt(String(turn.endTime || '').slice(0, 2), 10) < parseInt(String(turn.time || '').slice(0, 2), 10));
  if (overnight && end.getTime() <= start.getTime()) {
    end.setDate(end.getDate() + 1);
  }
  return end;
}

function memberTierLabel(member) {
  const tier = findTier(member?.tier);
  return String(tier?.label || '').trim();
}

/**
 * Valida una reserva nueva contra las reglas del espacio.
 * @returns {{ ok: true, turn: object, status: string } | { ok: false, error: string }}
 */
export function validateMemberBooking({
  facility,
  member,
  reservations = [],
  date,
  time,
  guests = 0,
  now = new Date(),
  asAdmin = false,
} = {}) {
  if (!facility) return { ok: false, error: 'Elegí un espacio.' };
  if (!asAdmin && isActivityOnlyMember(member)) {
    return {
      ok: false,
      error: isColoniaGuestMember(member)
        ? 'El acceso de colonia no incluye reservas de instalaciones.'
        : 'El acceso de pileta no incluye reservas de instalaciones.',
    };
  }
  if (!asAdmin && member && !memberMayOperateAccount(member)) {
    return { ok: false, error: 'Las reservas las hace el titular de la cuenta.' };
  }
  const adminStatus = String(facility.status || 'disponible');
  if (adminStatus === 'suspendido' || adminStatus === 'no_disponible' || adminStatus === 'mantenimiento') {
    return { ok: false, error: 'Ese espacio no está disponible.' };
  }

  const day = String(date || '').slice(0, 10);
  const today = todayISODateAR(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { ok: false, error: 'Seleccioná una fecha.' };
  if (day < today) return { ok: false, error: 'Esa fecha ya pasó.' };

  const advance = Number(facility.rules?.advanceDays) || 0;
  if (advance > 0 && day > addDaysIso(today, advance)) {
    return { ok: false, error: `Se puede reservar hasta ${advance} días antes.` };
  }

  const turn = turnByTime(facility, time);
  if (!turn) return { ok: false, error: 'Elegí un turno del espacio.' };

  const priorHours = Number(facility.rules?.hoursPrior) || 0;
  const startAt = turnStart(day, turn.time);
  const openDay = turn.openDay === true;
  if (!openDay && !asAdmin && startAt && priorHours > 0 && startAt.getTime() < now.getTime() + priorHours * 60 * 60 * 1000) {
    return { ok: false, error: `Hay que reservar con al menos ${priorHours} horas de anticipación.` };
  }
  if (openDay) {
    const endAt = turnEndAt(day, { ...turn, endTime: turn.endTime || '23:59' });
    if (endAt && now.getTime() > endAt.getTime()) {
      return { ok: false, error: 'Ese día ya terminó.' };
    }
  } else if (startAt && startAt.getTime() <= now.getTime()) {
    return { ok: false, error: 'Ese turno ya empezó.' };
  }

  const taken = openDay
    ? facilityDayTaken(reservations, { facilityId: facility.id, date: day })
    : hasReservationConflict(reservations, { facilityId: facility.id, date: day, time: turn.time, endTime: turn.endTime });
  if (taken) {
    return { ok: false, error: 'Ese turno ya está reservado.' };
  }

  const cap = guestCap(facility);
  if (cap > 0 && Number(guests) > cap) {
    return { ok: false, error: `El máximo de invitados es ${cap}.` };
  }

  const allowed = facility.rules?.allowedTierLabels;
  if (!asAdmin && Array.isArray(allowed) && allowed.length) {
    const label = memberTierLabel(member);
    if (!allowed.includes(label)) {
      return { ok: false, error: 'Tu categoría de cuota no puede reservar este espacio.' };
    }
  }

  if (!asAdmin && facility.rules?.limitOneApproved && member?.memberId) {
    const already = (reservations || []).some((res) => (
      String(res.memberId || '') === String(member.memberId)
      && res.facilityId === facility.id
      && res.status !== 'cancelled'
      && res.status !== 'rejected'
      && String(res.date || '').slice(0, 10) >= today
    ));
    if (already) return { ok: false, error: 'Ya tenés una reserva vigente en este espacio.' };
  }

  return {
    ok: true,
    turn,
    status: asAdmin ? 'confirmed' : reservationCreateStatus(facility),
  };
}
