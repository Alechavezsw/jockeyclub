/** Intervalos de minutos del calendario del club, independientes de la zona del navegador. */
function clockMinutes(value) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value || '')) return null;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function interval({ date, time, endTime, openDay }) {
  const day = Date.parse(date + 'T00:00:00Z') / 60000;
  const start = clockMinutes(time);
  if (!Number.isFinite(day) || start == null) return null;
  if (openDay) return [day, day + 1440];
  const end = clockMinutes(endTime);
  if (end == null) return [day + start, day + start + 1];
  return [day + start, day + end + (end <= start ? 1440 : 0)];
}

export function hasReservationConflict(reservations, requested, ignoreId = null) {
  const wanted = interval(requested);
  if (!wanted) return false;
  return (reservations || []).some((res) => {
    if (res.facilityId !== requested.facilityId || (ignoreId !== null && res.id === ignoreId)
      || ['cancelled', 'canceled', 'rejected'].includes(String(res.status).toLowerCase())) return false;
    const booked = interval(res);
    return booked && wanted[0] < booked[1] && booked[0] < wanted[1];
  });
}

export function reservationCoversTime(reservation, time) {
  return reservation != null && hasReservationConflict([reservation], {
    facilityId: reservation.facilityId, date: reservation.date, time,
  });
}

export function facilityDayTaken(reservations, requested, ignoreId = null) {
  return hasReservationConflict(reservations, { ...requested, time: '00:00', openDay: true }, ignoreId);
}
