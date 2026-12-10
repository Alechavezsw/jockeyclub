/**
 * Qué tabla de Supabase refresca qué bloque de la app.
 * Solo tablas que ya están en la publicación supabase_realtime.
 * El padrón (members y cuotas) lo escucha members-live: releer miles de socios
 * en cada cobro se hace una sola vez, con su propia espera.
 */
export const CLUB_LIVE_BUCKETS = {
  pool_accesses: 'pool',
  access_logs: 'door',
  reservations: 'bookings',
  reservation_waitlist: 'bookings',
  cash_movements: 'cash',
  cash_sessions: 'cash',
  unidentified_collections: 'cash',
  other_incomes: 'cash',
  expenses: 'cash',
  journal_entries: 'journal',
  claims: 'desk',
  news_posts: 'news',
  news_rsvps: 'news',
  guest_passes: 'desk',
  surveys: 'desk',
  portal_access_requests: 'access',
  app_settings: 'settings',
  club_events: 'events',
  event_registrations: 'events',
  alerts: 'alerts',
  alert_acknowledgements: 'alerts',
  employees: 'staff',
  employee_hr_records: 'staff',
  member_payments: 'own',
  dues_imputations: 'own',
  member_dues_entries: 'own',
  fee_period_closures: 'own',
  members: 'own',
};

export const MEMBER_LIVE_TABLES = [
  'members',
  'member_payments',
  'dues_imputations',
  'member_dues_entries',
  'fee_period_closures',
];

export function clubLiveBucket(table) {
  return CLUB_LIVE_BUCKETS[table] || null;
}

export function clubLiveTables() {
  return Object.keys(CLUB_LIVE_BUCKETS);
}

/**
 * Con más asientos tocados que esto (un cierre, una importación) se relee el libro
 * entero: una sola consulta grande sale más barata que muchas sueltas.
 */
export const JOURNAL_PATCH_LIMIT = 50;

/**
 * Aplica al libro sólo los asientos tocados: reemplaza o agrega los que volvieron
 * y quita los que ya no están (borrados o fuera de alcance). Orden: fecha más nueva
 * primero, como el libro completo.
 */
export function applyJournalPatch(prev, { ids = [], entries = [] } = {}) {
  const touched = new Set(ids.map(String));
  const kept = (prev || []).filter((entry) => !touched.has(String(entry?.id)));
  const fresh = new Map();
  for (const entry of entries || []) {
    if (entry?.id) fresh.set(String(entry.id), entry);
  }
  const next = [...kept, ...fresh.values()];
  return next
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => String(b.entry?.date || '').localeCompare(String(a.entry?.date || '')) || a.index - b.index)
    .map(({ entry }) => entry);
}

function mergeById(...lists) {
  const byId = new Map();
  for (const list of lists) {
    for (const row of list || []) {
      if (row?.id) byId.set(String(row.id), row);
    }
  }
  return [...byId.values()];
}

/** La ocupación anónima va primero; la ficha propia la pisa si es el mismo turno. */
function mergeOwnWithOccupancy(own = [], occupancy = []) {
  const byId = new Map();
  for (const row of occupancy || []) {
    if (row?.id) byId.set(String(row.id), row);
  }
  for (const row of own || []) {
    if (row?.id) byId.set(String(row.id), row);
  }
  return [...byId.values()];
}

/** Relee un bloque. Si falla, el llamador deja la pantalla como estaba. */
export async function pullClubLiveBucket(bucket, { repos, today, settingsKey, memberNumber, journalIds } = {}) {
  if (!repos) return null;

  if (bucket === 'pool') {
    return { poolAccesses: (await repos.listPoolAccesses()) || [] };
  }

  if (bucket === 'door') {
    return { entryLogs: (await repos.listAccessLogs({ limit: 200 })) || [] };
  }

  if (bucket === 'bookings') {
    const ownNumber = String(memberNumber || '').trim();
    if (ownNumber) {
      const [own, occupancy] = await Promise.all([
        repos.listReservations({ memberNumber: ownNumber, fromDate: today, limit: 80 }),
        repos.listReservationOccupancy({ fromDate: today, limit: 400 }),
      ]);
      return { reservations: mergeOwnWithOccupancy(own, occupancy) };
    }
    const [latest, upcoming, waitlist] = await Promise.all([
      repos.listReservations({ limit: 80, orderBy: 'created_at' }),
      repos.listReservations({ limit: 120, fromDate: today }),
      repos.listWaitlist(),
    ]);
    return {
      reservations: mergeById(latest, upcoming),
      waitlist: waitlist || [],
    };
  }

  if (bucket === 'cash') {
    const [
      cashSessions,
      cashMovements,
      unidentifiedCollections,
      otherIncomes,
      expenses,
    ] = await Promise.all([
      repos.listCashSessions(),
      repos.listCashMovements(),
      repos.listUnidentifiedCollections(),
      repos.listOtherIncomes(),
      repos.listExpenses(),
    ]);
    return {
      erp: {
        cashSessions: cashSessions || [],
        cashMovements: cashMovements || [],
        unidentifiedCollections: unidentifiedCollections || [],
        otherIncomes: otherIncomes || [],
        expenses: expenses || [],
      },
    };
  }

  if (bucket === 'journal') {
    const ids = [...new Set((journalIds || []).filter(Boolean).map(String))];
    if (ids.length && ids.length <= JOURNAL_PATCH_LIMIT && typeof repos.listJournalEntriesByIds === 'function') {
      return { journalPatch: { ids, entries: (await repos.listJournalEntriesByIds(ids)) || [] } };
    }
    return { journalEntries: (await repos.listJournalEntries()) || [] };
  }

  if (bucket === 'news') {
    const [newsList, rsvpList] = await Promise.all([
      repos.listNews({ limit: 40 }),
      repos.listRsvps().catch(() => null),
    ]);
    return {
      newsList: newsList || [],
      ...(Array.isArray(rsvpList) ? { rsvpList } : {}),
    };
  }

  if (bucket === 'alerts') {
    const [alerts, alertAcks] = await Promise.all([
      repos.listAlerts({ limit: 40 }),
      repos.listAlertAcks(),
    ]);
    return {
      erp: {
        alerts: alerts || [],
        alertAcks: alertAcks || [],
      },
    };
  }

  if (bucket === 'desk') {
    const [claims, guestPasses, surveys] = await Promise.all([
      repos.listClaims({ limit: 80 }),
      repos.listGuestPasses(),
      repos.listSurveys(),
    ]);
    return {
      claims: claims || [],
      guestPasses: guestPasses || [],
      surveys: surveys || [],
    };
  }

  if (bucket === 'access') {
    return { portalAccessRequests: (await repos.listPortalAccessRequests()) || [] };
  }

  if (bucket === 'events') {
    const [clubEvents, eventRegistrations] = await Promise.all([
      repos.listClubEvents(),
      repos.listEventRegistrations(),
    ]);
    return {
      erp: {
        clubEvents: clubEvents || [],
        eventRegistrations: eventRegistrations || [],
      },
    };
  }

  if (bucket === 'staff') {
    const [staffMembers, staffHrRecords] = await Promise.all([
      repos.listEmployees(),
      repos.listHrRecords(),
    ]);
    return {
      staffMembers: staffMembers || [],
      staffHrRecords: staffHrRecords || [],
    };
  }

  if (bucket === 'settings') {
    const key = String(settingsKey || '').trim();
    if (!key) return null;
    return { setting: { key, value: await repos.getSetting(key) } };
  }

  return null;
}
