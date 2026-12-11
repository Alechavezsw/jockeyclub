import * as M from '../mappers';
import { unwrap, throwOnError } from '../errors';
import { SYSTEM_ADMIN_ROLES } from '../../domain/auth/roles';
import { accumulateClubMailProgress } from '../../domain/messaging/clubNotice';
import { dedupeGateOperators } from '../../domain/auth/gatePorters';
import { isUuid, sb, audit } from './shared.js';

/** Usuarios con cuenta en el portal (public.profiles). */
export async function countRegisteredProfiles() {
  const { count, error } = await sb()
    .from('profiles')
    .select('id', { count: 'exact', head: true });
  if (error) throw new Error(error.message || 'No se pudieron contar usuarios registrados');
  return count || 0;
}

export async function listProfiles() {
  const rows = await unwrap(
    sb()
      .from('profiles')
      .select('*, profile_authorizations(*), profile_identifiers(*)')
      .order('created_at', { ascending: false }),
    'No se pudieron cargar usuarios registrados'
  );
  const withRoles = await attachProfileRoles(rows || []);
  return withRoles.map(M.profileFromRow);
}

/** Solo administradores del sistema (admin / superadmin), aunque también sean socios. */
export async function listSystemAdminProfiles() {
  const [roleRows, columnRows] = await Promise.all([
    unwrap(
      sb()
        .from('profile_roles')
        .select('profile_id')
        .in('role_key', SYSTEM_ADMIN_ROLES)
        .is('revoked_at', null),
      'No se pudieron cargar administradores del sistema'
    ),
    unwrap(
      sb()
        .from('profiles')
        .select('id')
        .in('role', SYSTEM_ADMIN_ROLES),
      'No se pudieron cargar administradores del sistema'
    ),
  ]);
  const ids = [...new Set([
    ...(roleRows || []).map((r) => r.profile_id),
    ...(columnRows || []).map((r) => r.id),
  ].filter(Boolean))];
  if (!ids.length) return [];

  const rows = await unwrap(
    sb()
      .from('profiles')
      .select('*, profile_authorizations(*), profile_identifiers(*)')
      .in('id', ids)
      .order('created_at', { ascending: false }),
    'No se pudieron cargar administradores del sistema'
  );
  const withRoles = await attachProfileRoles(rows || []);
  return withRoles.map(M.profileFromRow).filter((p) => (
    SYSTEM_ADMIN_ROLES.includes(String(p.role || '').toLowerCase())
    || (p.roles || []).some((r) => SYSTEM_ADMIN_ROLES.includes(String(r.roleKey || '').toLowerCase()))
  ));
}

function porterDisplayName(row) {
  const full = String(row?.full_name || '').trim();
  if (full) return full;
  const parts = [row?.first_name, row?.last_name].map((part) => String(part || '').trim()).filter(Boolean);
  return parts.join(' ');
}

/** Operadores de portería: id y nombre, para elegir quién rinde. */
export async function listGateOperators() {
  const [byRole, byColumn] = await Promise.all([
    unwrap(
      sb().from('profile_roles').select('profile_id').eq('role_key', 'gate_operator').is('revoked_at', null),
      'No se pudieron cargar los porteros'
    ),
    unwrap(
      sb().from('profiles').select('id').eq('role', 'gate_operator'),
      'No se pudieron cargar los porteros'
    ),
  ]);
  const ids = [...new Set([
    ...(byRole || []).map((row) => row.profile_id),
    ...(byColumn || []).map((row) => row.id),
  ].filter(Boolean))];
  if (!ids.length) return [];
  const rows = await unwrap(
    sb().from('profiles').select('id, full_name, first_name, last_name, role, is_active').in('id', ids),
    'No se pudieron cargar los porteros'
  );
  return dedupeGateOperators(
    (rows || [])
      .filter((row) => row.is_active !== false)
      .map((row) => ({
        id: row.id,
        fullName: porterDisplayName(row),
        role: row.role,
      })),
  );
}

export async function getProfile(profileId) {
  if (!isUuid(profileId)) throw new Error('Perfil inválido');
  const row = await unwrap(
    sb()
      .from('profiles')
      .select('*, profile_authorizations(*), profile_identifiers(*)')
      .eq('id', profileId)
      .maybeSingle(),
    'No se pudo cargar el perfil'
  );
  if (!row) return null;
  const [withRoles] = await attachProfileRoles([row]);
  return M.profileFromRow(withRoles);
}

async function attachProfileRoles(rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return list;
  const ids = list.map((r) => r.id).filter(Boolean);
  if (!ids.length) return list.map((r) => ({ ...r, profile_roles: r.profile_roles || [] }));

  const roleRows = await unwrap(
    sb()
      .from('profile_roles')
      .select('*')
      .in('profile_id', ids)
      .is('revoked_at', null)
      .order('created_at', { ascending: true }),
    'No se pudieron cargar roles de usuarios'
  );

  const byProfile = {};
  (roleRows || []).forEach((r) => {
    (byProfile[r.profile_id] ||= []).push(r);
  });

  return list.map((r) => ({
    ...r,
    profile_roles: byProfile[r.id] || [],
  }));
}

export async function updateProfile(profileId, patch = {}) {
  if (!isUuid(profileId)) throw new Error('Perfil inválido');
  const row = {};
  if (patch.fullName !== undefined) row.full_name = patch.fullName;
  if (patch.firstName !== undefined) row.first_name = patch.firstName || null;
  if (patch.lastName !== undefined) row.last_name = patch.lastName || null;
  if (patch.phone !== undefined) row.phone = patch.phone || null;
  if (patch.avatarUrl !== undefined) row.avatar_url = patch.avatarUrl || null;
  if (patch.documentType !== undefined) row.document_type = patch.documentType || null;
  if (patch.documentNumber !== undefined) row.document_number = patch.documentNumber || null;
  if (patch.gender !== undefined) row.gender = patch.gender || null;
  if (patch.birthDate !== undefined) row.birth_date = patch.birthDate || null;
  if (patch.bloodType !== undefined) row.blood_type = patch.bloodType || null;
  if (patch.healthInsurance !== undefined) row.health_insurance = patch.healthInsurance || null;
  if (patch.emergencyPhone !== undefined) row.emergency_phone = patch.emergencyPhone || null;
  if (patch.emergencyClinic !== undefined) row.emergency_clinic = patch.emergencyClinic || null;
  if (patch.address !== undefined) row.address = patch.address || null;
  if (patch.prismaId !== undefined) row.prisma_id = patch.prismaId || null;
  // El rol primario no se cambia por acá: solo replaceProfileRoles (superadmin).
  if (patch.isActive !== undefined) row.is_active = Boolean(patch.isActive);
  if (patch.disciplineIds !== undefined) {
    row.discipline_ids = Array.isArray(patch.disciplineIds)
      ? patch.disciplineIds.map((id) => String(id).trim().toLowerCase()).filter(Boolean)
      : [];
  }

  if (patch.firstName !== undefined || patch.lastName !== undefined) {
    const first = patch.firstName !== undefined ? patch.firstName : undefined;
    const last = patch.lastName !== undefined ? patch.lastName : undefined;
    if (first !== undefined || last !== undefined) {
      // full_name se recalcula si vienen ambos o uno + el otro ya en DB vía cliente
      if (patch.fullName === undefined && first !== undefined && last !== undefined) {
        row.full_name = [first, last].filter(Boolean).join(' ').trim() || null;
      }
    }
  }

  if (patch.username !== undefined || patch.contactEmail !== undefined || patch.meta !== undefined) {
    const current = await unwrap(
      sb().from('profiles').select('meta').eq('id', profileId).maybeSingle(),
      'No se pudo leer meta del perfil'
    );
    const prevMeta = current?.meta && typeof current.meta === 'object' ? current.meta : {};
    row.meta = {
      ...prevMeta,
      ...(patch.meta && typeof patch.meta === 'object' ? patch.meta : {}),
    };
    if (patch.username !== undefined) {
      row.meta.username = String(patch.username || '').trim() || null;
    }
    if (patch.contactEmail !== undefined) {
      row.meta.contactEmail = String(patch.contactEmail || '').trim() || null;
    }
  }

  const saved = await unwrap(
    sb().from('profiles').update(row).eq('id', profileId).select('*, profile_authorizations(*), profile_identifiers(*)').single(),
    'No se pudo actualizar el usuario'
  );
  const [withRoles] = await attachProfileRoles([saved]);
  await audit('profile.update', 'profile', saved.id, patch);
  return M.profileFromRow(withRoles);
}

/** Alta de usuario Auth + ficha (vía edge function admin). */
export async function createPortalUser(payload, options = {}) {
  const { data: sessionData } = await sb().auth.getSession();
  const token = sessionData?.session?.access_token;
  if (!token) throw new Error('Sesión no válida. Volvé a iniciar sesión.');

  const { data, error } = await sb().functions.invoke('admin-create-user', {
    body: { ...payload, action: 'create' },
  });

  if (error) {
    let detail = error.message || 'No se pudo crear el usuario';
    try {
      const ctx = error.context;
      if (ctx && typeof ctx.json === 'function') {
        const body = await ctx.json();
        if (body?.error) detail = body.error;
      }
    } catch {
      /* ignore */
    }
    throw new Error(data?.error || detail);
  }
  if (data?.error) throw new Error(data.error);
  if (!data?.profile) throw new Error('Respuesta inválida al crear usuario');

  let profile = M.profileFromRow(data.profile);
  const tasks = [
    audit('profile.create', 'profile', profile.id, {
      email: payload.email,
      username: payload.username,
      roles: payload.roles || [],
    }),
  ];
  if (options.assignRoles !== false && Array.isArray(payload.roles) && payload.roles.length) {
    tasks.push(replaceProfileRoles(profile.id, payload.roles).then((next) => {
      profile = next;
    }));
  }
  await Promise.all(tasks);
  return profile;
}

/**
 * Cuenta de portal que ya usa ese email, si no está vinculada a otro socio.
 * Sirve para no intentar cambiar el email de la ficha vieja (@jockey.sj).
 */
export async function portalProfileIdForLogin(email, memberDbId) {
  const login = String(email || '').trim().toLowerCase();
  if (!login.includes('@')) return null;
  const rows = await unwrap(
    sb().from('profiles').select('id').eq('email', login).limit(1),
    'No se pudo buscar el email'
  );
  const profileId = rows?.[0]?.id;
  if (!profileId) return null;
  const owners = await unwrap(
    sb().from('members').select('id, member_number').eq('profile_id', profileId),
    'No se pudo verificar el acceso'
  );
  const other = (owners || []).find((row) => row.id !== memberDbId);
  if (other) {
    throw new Error(`Ese email ya es el acceso del socio Nº ${other.member_number || '—'}.`);
  }
  return profileId;
}

/**
 * El mail ya es el acceso de un integrante del mismo grupo.
 * Si quien pide es el titular y ese mail está en su ficha, el acceso pasa a él.
 */
export async function claimPrincipalPortalProfile(memberDbId, email) {
  const login = String(email || '').trim().toLowerCase();
  if (!isUuid(memberDbId) || !login.includes('@')) return null;
  const rows = await unwrap(
    sb().from('profiles').select('id').eq('email', login).limit(1),
    'No se pudo buscar el email'
  );
  const profileId = rows?.[0]?.id;
  if (!profileId) return null;
  const owners = await unwrap(
    sb().from('members').select('id').eq('profile_id', profileId),
    'No se pudo verificar el acceso'
  );
  const otherId = (owners || []).find((row) => row.id !== memberDbId)?.id;
  if (!otherId) return profileId;
  const people = await unwrap(
    sb().from('members').select('id, member_number, email, meta').in('id', [memberDbId, otherId]),
    'No se pudo leer el grupo familiar'
  );
  const mine = (people || []).find((row) => row.id === memberDbId);
  const other = (people || []).find((row) => row.id === otherId);
  const mineNumber = String(mine?.member_number || '').trim();
  const minePrincipal = String(mine?.meta?.familyPrincipalNumber || mineNumber).trim();
  const otherPrincipal = String(other?.meta?.familyPrincipalNumber || other?.member_number || '').trim();
  const ownsTheMailbox = String(mine?.email || '').trim().toLowerCase() === login;
  const isPrincipal = Boolean(mineNumber) && minePrincipal === mineNumber;
  const sameFamily = Boolean(minePrincipal) && minePrincipal === otherPrincipal;
  if (!ownsTheMailbox || !isPrincipal || !sameFamily) {
    throw new Error(`Ese email ya es el acceso del socio Nº ${other?.member_number || '—'}.`);
  }
  await unwrap(
    sb().from('members').update({ profile_id: null }).eq('id', otherId).eq('profile_id', profileId),
    'No se pudo soltar el acceso del grupo'
  );
  return profileId;
}

/** Regenera la contraseña de un usuario existente (staff para socios; admin+ para el resto). */
export async function resetPortalUserPassword(profileId, password, email, options = {}) {
  if (!isUuid(profileId)) throw new Error('Perfil inválido');
  if (!password || String(password).length < 6) {
    throw new Error('La contraseña debe tener al menos 6 caracteres');
  }

  const { data: sessionData } = await sb().auth.getSession();
  const token = sessionData?.session?.access_token;
  if (!token) throw new Error('Sesión no válida. Volvé a iniciar sesión.');

  const loginEmail = String(email || '').trim().toLowerCase();
  const memberId = options?.memberId && isUuid(options.memberId) ? options.memberId : null;
  const { data, error } = await sb().functions.invoke('admin-create-user', {
    body: {
      action: 'reset_password',
      userId: profileId,
      password,
      ...(loginEmail.includes('@') ? { email: loginEmail } : {}),
      ...(memberId ? { memberId, actorName: options?.actorName || '', username: options?.username || '' } : {}),
    },
  });

  if (error) {
    let detail = error.message || 'No se pudo regenerar la contraseña';
    try {
      const ctx = error.context;
      if (ctx && typeof ctx.json === 'function') {
        const body = await ctx.json();
        if (body?.error) detail = body.error;
      }
    } catch {
      /* ignore */
    }
    if (/error updating user/i.test(detail)) {
      detail = 'Ese email ya pertenece a otra cuenta del portal.';
    }
    throw new Error(data?.error || detail);
  }
  if (data?.error) throw new Error(data.error);

  void audit('profile.reset_password', 'profile', profileId, { reset: true });
  return true;
}

/** Aviso de vencimiento del socio de la sesión: campanita + mail, una vez por fecha. */
export async function requestOwnDueNotice() {
  const { data: sessionData } = await sb().auth.getSession();
  if (!sessionData?.session?.access_token) return { ok: false };
  const { data, error } = await sb().functions.invoke('send-due-notices', {
    body: { scope: 'self' },
  });
  if (error || data?.error) return { ok: false };
  return { ok: true, sent: data?.sent || 0 };
}

/** Envía la plantilla de acceso por Resend (edge function). */
export async function sendAccessInviteEmail({
  to,
  name,
  username,
  loginEmail,
  password,
  portalUrl,
  logoUrl,
  kind = 'invite',
} = {}) {
  const dest = String(to || '').trim();
  if (!dest || !dest.includes('@')) {
    throw new Error('Falta el email de contacto para enviar el acceso.');
  }
  const { data: sessionData } = await sb().auth.getSession();
  if (!sessionData?.session?.access_token) {
    throw new Error('Sesión no válida. Volvé a iniciar sesión.');
  }
  const { data, error } = await sb().functions.invoke('send-access-invite', {
    body: {
      to: dest,
      name,
      username,
      loginEmail,
      password,
      portalUrl,
      logoUrl,
      kind: kind === 'password_changed' ? 'password_changed' : 'invite',
    },
  });
  if (error) {
    let detail = error.message || 'No se pudo enviar el mail';
    try {
      const ctx = error.context;
      if (ctx && typeof ctx.json === 'function') {
        const body = await ctx.json();
        if (body?.error) detail = body.error;
      }
    } catch {
      /* ignore */
    }
    throw new Error(data?.error || detail);
  }
  if (data?.error) throw new Error(data.error);
  return { ok: true, id: data?.id || null, to: dest };
}

async function invokeFunction(name, body, fallback) {
  const { data, error } = await sb().functions.invoke(name, { body });
  if (error) {
    let detail = error.message || fallback;
    try {
      const ctx = error.context;
      if (ctx && typeof ctx.json === 'function') {
        const parsed = await ctx.json();
        if (parsed?.error) detail = parsed.error;
      }
    } catch {
      /* ignore */
    }
    const raw = String(data?.error || detail || fallback);
    if (/restricted to only send/i.test(raw)) {
      throw new Error('La clave de Resend solo puede enviar. Hace falta una clave con acceso a la bandeja.');
    }
    if (/Failed to send a request to the Edge Function/i.test(raw)) {
      throw new Error(name === 'send-club-mail'
        ? 'El envío de mail no está disponible. Reintentá.'
        : 'La bandeja de mail no está disponible. Reintentá.');
    }
    throw new Error(raw);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

export function myPoolSeasonQuote(items) {
  return unwrap(sb().rpc('my_pool_season_quote',{p_items:items}), 'No se pudo consultar el derecho a pileta.');
}

export async function createMercadoPagoCheckout({
  kind = 'dues',
  amount,
  discount = 0,
  discountDetail = '',
  memberNumber,
  concept,
  guestName,
  poolNumbers = null,
  booking = null,
  schedule = null,
  chargeScope = null,
  chargeBreakdown = null,
  creditApplied = 0,
  enrollmentId = null,
  enrollmentIds = null,
  coloniaScope = 'todo',
  coloniaFamilyId = null,
  releaseFamilyDraft = false,
  channel,
  payerEmail = '',
  restartAdhesion = false,
  origin = typeof window !== 'undefined' ? window.location.origin : '',
} = {}) {
  return invokeFunction('mp-create', {
    kind,
    amount,
    discount,
    discountDetail,
    memberNumber,
    concept,
    guestName,
    ...(poolNumbers ? {poolNumbers} : {}),
    booking,
    schedule,
    chargeScope,
    chargeBreakdown,
    creditApplied,
    enrollmentId,
    ...(enrollmentIds ? {enrollmentIds} : {}),
    coloniaScope,
    coloniaFamilyId,
    ...(releaseFamilyDraft ? {releaseFamilyDraft:true} : {}),
    channel,
    ...(payerEmail ? { payerEmail } : {}),
    ...(restartAdhesion ? { restartAdhesion: true } : {}),
    origin,
  }, 'No se pudo abrir Mercado Pago');
}

/** Adhesión abierta (activa o pendiente) del socio — una sola por ficha. */
export async function getOpenDuesSubscription(memberId, memberNumber = '') {
  const mid = String(memberId || '').trim();
  const nro = String(memberNumber || '').replace(/\D/g, '');
  if (!mid && !nro) return null;
  let query = sb()
    .from('mp_intents')
    .select('id, status, amount, concept, payer_email, preapproval_id, init_point, sandbox_init_point, applied_at, created_at')
    .eq('kind', 'subscription')
    .in('status', ['pending', 'in_process', 'authorized', 'approved'])
    .order('created_at', { ascending: false })
    .limit(10);
  if (mid && isUuid(mid)) query = query.eq('member_id', mid);
  else if (nro) query = query.eq('member_number', nro);
  else return null;
  const rows = await unwrap(query, 'No se pudo leer la adhesión al débito');
  if (!rows?.length) return null;
  const active = rows.find((row) => {
    const st = String(row.status || '').toLowerCase();
    return st === 'authorized' || st === 'approved';
  });
  return active || rows[0] || null;
}

/** Adhesiones al débito y los cobros que ya generaron. */
export async function listDuesSubscriptions() {
  const adhesions = await unwrap(
    sb()
      .from('mp_intents')
      .select('id, status, member_id, member_number, amount, concept, payer_email, preapproval_id, init_point, sandbox_init_point, applied_at, created_at, meta')
      .eq('kind', 'subscription')
      .order('created_at', { ascending: false }),
    'No se pudieron cargar las suscripciones',
  );
  const charges = await unwrap(
    sb()
      .from('mp_intents')
      .select('id, status, amount, concept, applied_at, created_at, meta')
      .eq('kind', 'dues')
      .filter('meta->>channel', 'eq', 'subscription')
      .order('created_at', { ascending: false }),
    'No se pudieron cargar los débitos',
  );
  const ids = [...new Set((adhesions || []).map((row) => row.member_id).filter(Boolean))];
  const members = ids.length
    ? await unwrap(
      sb()
        .from('members')
        .select('id, full_name, member_number, phone, tier, status, outstanding_balance, email, meta')
        .in('id', ids),
      'No se pudieron cargar los socios suscriptos',
    )
    : [];
  return { adhesions: adhesions || [], charges: charges || [], members: members || [] };
}

/** Consulta estados y débitos en Mercado Pago sin modificar cobros ni adhesiones. */
export async function inspectDuesSubscriptions({ intentIds } = {}) {
  return invokeFunction('mp-create', {
    action: 'subscription_inspect',
    ...(intentIds?.length ? { intentIds } : {}),
  }, 'No se pudieron consultar las suscripciones en Mercado Pago.');
}

/** Registra pagos existentes y sincroniza adhesiones; no inicia nuevos débitos. */
export async function reconcileDuesSubscriptions({ intentIds = [] } = {}) {
  const ids = [...new Set(intentIds.map((id) => String(id || '').trim()).filter(Boolean))];
  if (!ids.length) throw new Error('Elegí las suscripciones que querés conciliar.');
  return invokeFunction('mp-create', {
    action: 'subscription_reconcile',
    intentIds: ids,
    notifications: false,
  }, 'No se pudieron conciliar las suscripciones.');
}

/** Prepara una adhesión pendiente; el socio confirma el medio de pago en MP. */
export async function prepareDuesSubscription({ intentId, payerEmail } = {}) {
  if (!intentId) throw new Error('Elegí la solicitud de adhesión.');
  return invokeFunction('mp-create', {
    action: 'subscription_prepare',
    intentId,
    payerEmail: String(payerEmail || '').trim(),
  }, 'No se pudo preparar el enlace de adhesión.');
}

export async function getMercadoPagoIntent(id) {
  if (!id) return null;
  const row = await unwrap(
    sb().from('mp_intents').select('*').eq('id', id).maybeSingle(),
    'No se pudo leer el cobro de Mercado Pago',
  );
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    amount: Number(row.amount) || 0,
    initPoint: row.init_point || row.sandbox_init_point || '',
    qrData: row.meta?.qr_data || '',
    appliedAt: row.applied_at || null,
    reservationId: row.meta?.reservation_id || null,
    reconciliationPending: !row.applied_at && row.meta?.reconciliationState === 'pending',
    providerPaymentId: row.provider_payment_id,
    memberNumber: row.member_number,
  };
}

/** Mail del boleto de Mercado Pago al socio logueado. El destino sale de su ficha. */
export async function sendPaymentBoletoEmail({
  amountLabel,
  receiptNo,
  periodLabel,
  pdfBase64,
  fileName,
} = {}) {
  const { data, error } = await sb().functions.invoke('send-payment-boleto', {
    body: {
      amountLabel,
      receiptNo,
      periodLabel,
      pdfBase64,
      fileName,
    },
  });
  if (error) {
    let detail = error.message || 'No se pudo enviar el boleto por mail';
    try {
      const ctx = error.context;
      if (ctx && typeof ctx.json === 'function') {
        const body = await ctx.json();
        if (body?.error) detail = body.error;
      }
    } catch {
      /* ignore */
    }
    throw new Error(data?.error || detail);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

/**
 * Envía boletos/comprobantes de un lote de importación Excel (edge send-import-receipts).
 * Reintenta mientras queden pendientes del mismo importSource.
 */
export async function sendImportReceiptsBatch({
  importSource,
  limit = 40,
  maxRounds = 40,
  onProgress,
} = {}) {
  const source = String(importSource || '').trim();
  if (!source) throw new Error('Falta importSource del lote.');
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  let rounds = 0;
  let pending = null;
  while (rounds < maxRounds) {
    rounds += 1;
    const { data, error } = await sb().functions.invoke('send-import-receipts', {
      body: { importSource: source, limit },
    });
    if (error) {
      let detail = error.message || 'No se pudieron enviar los boletos';
      try {
        const ctx = error.context;
        if (ctx && typeof ctx.json === 'function') {
          const body = await ctx.json();
          if (body?.error) detail = body.error;
        }
      } catch {
        /* ignore */
      }
      throw new Error(data?.error || detail);
    }
    if (data?.error) throw new Error(data.error);
    sent += Number(data?.sent) || 0;
    skipped += Number(data?.skipped) || 0;
    failed += Number(data?.failed) || 0;
    pending = Number(data?.pending);
    if (typeof onProgress === 'function') {
      onProgress({
        rounds,
        sent,
        skipped,
        failed,
        pending: Number.isFinite(pending) ? pending : null,
        last: data,
      });
    }
    const processed = Number(data?.processed) || 0;
    if (!processed || (Number.isFinite(pending) && pending <= processed)) break;
  }
  return { ok: true, importSource: source, sent, skipped, failed, rounds, pending };
}

/** Comprobante de pago (caja / cuota) al mail real del socio. Misma regla que Mercado Pago. */
export async function sendPaymentReceiptEmail({
  memberNumber,
  amountLabel,
  receiptNo,
  concept,
  methodLabel,
  dateLabel,
  periodLabel,
  pdfBase64,
  fileName,
} = {}) {
  const { data, error } = await sb().functions.invoke('send-payment-receipt', {
    body: {
      memberNumber,
      amountLabel,
      receiptNo,
      concept,
      methodLabel,
      dateLabel,
      periodLabel,
      pdfBase64,
      fileName,
    },
  });
  if (error) {
    let detail = error.message || 'No se pudo enviar el comprobante por mail';
    try {
      const ctx = error.context;
      if (ctx && typeof ctx.json === 'function') {
        const body = await ctx.json();
        if (body?.error) detail = body.error;
      }
    } catch {
      /* ignore */
    }
    throw new Error(data?.error || detail);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

/** Comunicado por mail (uno o a todos). Reintenta mientras queden lotes. */
async function requireMailSession() {
  const { data: sessionData } = await sb().auth.getSession();
  if (!sessionData?.session?.access_token) {
    throw new Error('Sesión vencida. Volvé a entrar.');
  }
}

/** Cuenta el padrón en el servidor. No envía correos. */
export async function previewClubMail({
  subject,
  text,
  audience = 'all',
  memberNumber = '',
  images = [],
} = {}) {
  await requireMailSession();
  return invokeFunction('send-club-mail', {
    action: 'preview',
    subject,
    text,
    audience,
    memberNumber,
    images,
  }, 'No se pudo revisar los destinatarios');
}

/** Motivo de un socio, sin la lista completa de correos. */
export async function lookupClubMailMember(query) {
  await requireMailSession();
  return invokeFunction('send-club-mail', {
    action: 'lookup',
    query,
  }, 'No se pudo buscar ese socio');
}

/** Cierra una campaña en duda. No reenvía correos. */
export async function acknowledgeClubMailHold(campaignId) {
  await requireMailSession();
  return invokeFunction('send-club-mail', {
    action: 'acknowledge',
    campaignId,
  }, 'No se pudo dejar constancia de la revisión');
}

/** Estado de una campaña. Aceptado no es lo mismo que entregado. */
export async function clubMailCampaignStatus(campaignId) {
  await requireMailSession();
  return invokeFunction('send-club-mail', {
    action: 'status',
    campaignId,
  }, 'No se pudo leer la campaña');
}

export async function sendClubMailCampaign({
  subject,
  text,
  audience = 'all',
  memberNumber = '',
  campaignId,
  previewId = '',
  images = [],
  onProgress,
} = {}) {
  await requireMailSession();
  let id = campaignId || (typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `camp-${Date.now()}`);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let more = true;
  let guard = 0;
  let lastError = '';
  while (more && guard < 40) {
    const data = await invokeFunction('send-club-mail', {
      action: 'send',
      subject,
      text,
      audience,
      memberNumber,
      campaignId: id,
      previewId,
      images,
    }, 'No se pudo enviar el mail');
    const progress = accumulateClubMailProgress(
      { sent, failed, skipped, campaignId: id },
      data,
    );
    sent = progress.sent;
    failed = progress.failed;
    skipped = progress.skipped;
    more = progress.more;
    id = progress.campaignId || id;
    lastError = String(data?.error || '');
    guard += 1;
    if (typeof onProgress === 'function') onProgress({ sent, failed, skipped, more, campaignId: id });
    if (audience === 'one') break;
  }
  if (lastError && sent === 0 && failed === 0) {
    throw new Error(lastError);
  }
  return { ok: true, sent, failed, skipped, campaignId: id };
}

/** Bandeja de mail recibido en socios@ (Resend inbox). */
export async function listClubInbox() {
  const data = await invokeFunction('club-mail-inbox', { action: 'list' }, 'No se pudo leer el mail recibido');
  const threads = Array.isArray(data?.threads) ? data.threads : [];
  return {
    threads,
    total: Number(data?.total) || threads.length,
    unread: Number(data?.unread) || threads.filter((row) => row?.unread).length,
    truncated: Boolean(data?.truncated),
  };
}

export async function readClubInboxThread(threadId) {
  const data = await invokeFunction('club-mail-inbox', { action: 'read', threadId }, 'No se pudo abrir el mail');
  return Array.isArray(data?.emails) ? data.emails : [];
}

export async function markClubInboxThreadRead(threadId) {
  const data = await invokeFunction(
    'club-mail-inbox',
    { action: 'mark_read', threadId },
    'No se pudo marcar el mail como leído',
  );
  return Boolean(data?.ok);
}

/** Bandeja de comunicados por mail enviados desde Mensajería. */
export async function listClubMailSends({ limit = 500 } = {}) {
  const { data, error } = await sb()
    .from('club_mail_sends')
    .select('id, campaign_id, email, member_number, subject, resend_id, email_error, created_at')
    .order('created_at', { ascending: false })
    .limit(Math.min(2000, Math.max(1, Number(limit) || 500)));
  throwOnError(error, 'No se pudo leer la bandeja de mail');
  return (data || []).map((row) => ({
    id: row.id,
    campaignId: row.campaign_id,
    email: row.email,
    memberNumber: row.member_number,
    subject: row.subject,
    sent: Boolean(row.resend_id),
    error: row.email_error || '',
    createdAt: row.created_at,
  }));
}

export async function replaceProfileAuthorizations(profileId, authorizations = []) {
  if (!isUuid(profileId)) throw new Error('Perfil inválido');
  await unwrap(
    sb().from('profile_authorizations').delete().eq('profile_id', profileId),
    'No se pudieron limpiar autorizaciones'
  );
  const rows = (authorizations || [])
    .filter((a) => a.title || a.kind)
    .map((a) => ({
      profile_id: profileId,
      kind: a.kind || 'custom',
      title: a.title || a.kind || 'Autorización',
      role_label: a.roleLabel || null,
      expires_at: a.expiresAt || null,
      pin: a.pin || null,
      meta: {},
    }));
  if (!rows.length) return [];
  const saved = await unwrap(
    sb().from('profile_authorizations').insert(rows).select(),
    'No se pudieron guardar autorizaciones'
  );
  return saved || [];
}

export async function replaceProfileIdentifiers(profileId, identifiers = []) {
  if (!isUuid(profileId)) throw new Error('Perfil inválido');
  await unwrap(
    sb().from('profile_identifiers').delete().eq('profile_id', profileId),
    'No se pudieron limpiar identificadores'
  );
  const rows = (identifiers || [])
    .filter((i) => i.idType && i.identifier)
    .map((i) => ({
      profile_id: profileId,
      id_type: i.idType,
      identifier: i.identifier,
      meta: {},
    }));
  if (!rows.length) return [];
  const saved = await unwrap(
    sb().from('profile_identifiers').insert(rows).select(),
    'No se pudieron guardar identificadores'
  );
  return saved || [];
}

const SYSTEM_ROLE_LABELS = {
  member: 'Socio',
  teacher: 'Profesor',
  staff: 'Personal',
  hr: 'Recursos humanos',
  admin_employee: 'Empleado de administración',
  gate_operator: 'Operador de portería',
  pool_operator: 'Operario de pileta',
  cashier: 'Cajero',
  accountant: 'Contador',
  admin: 'Administrador',
  superadmin: 'Superadministrador',
};

/** Reemplaza el set activo de roles (sistema + títulos). Todo queda auditado por trigger. */
export async function replaceProfileRoles(profileId, roles = []) {
  if (!isUuid(profileId)) throw new Error('Perfil inválido');
  const { data: { user } } = await sb().auth.getUser();

  const desired = [];
  const seen = new Set();
  for (const raw of roles || []) {
    const roleKey = String(raw.roleKey || raw.key || raw).trim().toLowerCase();
    if (!roleKey || seen.has(roleKey)) continue;
    seen.add(roleKey);
    const kind = raw.kind || (SYSTEM_ROLE_LABELS[roleKey] ? 'system' : 'title');
    const label = raw.label || SYSTEM_ROLE_LABELS[roleKey] || roleKey;
    desired.push({ roleKey, kind, label });
  }

  const existing = await unwrap(
    sb().from('profile_roles').select('*').eq('profile_id', profileId).is('revoked_at', null),
    'No se pudieron leer roles del perfil'
  );

  const existingByKey = new Map((existing || []).map((r) => [String(r.role_key).toLowerCase(), r]));
  const desiredKeys = new Set(desired.map((d) => d.roleKey));

  // Revocar los que ya no están
  for (const [key, row] of existingByKey) {
    if (!desiredKeys.has(key)) {
      await unwrap(
        sb().from('profile_roles').update({ revoked_at: new Date().toISOString() }).eq('id', row.id),
        'No se pudo revocar rol'
      );
    }
  }

  // Alta de nuevos
  const toInsert = desired
    .filter((d) => !existingByKey.has(d.roleKey))
    .map((d) => ({
      profile_id: profileId,
      role_key: d.roleKey,
      label: d.label,
      kind: d.kind,
      granted_by: user?.id || null,
    }));

  if (toInsert.length) {
    await unwrap(
      sb().from('profile_roles').insert(toInsert),
      'No se pudieron asignar roles'
    );
  }

  const refreshed = await unwrap(
    sb().from('profiles').select('*, profile_authorizations(*), profile_identifiers(*)').eq('id', profileId).single(),
    'No se pudo recargar el perfil'
  );
  const [withRoles] = await attachProfileRoles([refreshed]);
  return M.profileFromRow(withRoles);
}

/**
 * Todo lo que este usuario hizo (actor), no los cambios sobre su ficha.
 * Une audit_logs + cobros + asientos + caja + débitos.
 */
export async function listProfileActorActivity(profileId, { limit = 500, days = 120 } = {}) {
  if (!isUuid(profileId)) throw new Error('Perfil inválido');
  const since = new Date();
  since.setDate(since.getDate() - Math.max(7, Number(days) || 120));
  const sinceIso = since.toISOString();
  const cap = Math.min(Math.max(Number(limit) || 500, 50), 1200);

  const safe = async (promise) => {
    try {
      return await promise;
    } catch {
      return [];
    }
  };

  const [auditRows, payments, journals, sessions, debitMoves] = await Promise.all([
    safe(unwrap(
      sb()
        .from('audit_logs')
        .select('id, actor_id, action, entity_type, entity_id, payload, created_at')
        .eq('actor_id', profileId)
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(cap),
      'No se pudo cargar la actividad del usuario',
    )),
    safe(unwrap(
      sb()
        .from('member_payments')
        .select('id, amount, concept, paid_at, created_at, member_id, meta, members(member_number, full_name)')
        .eq('recorded_by', profileId)
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(cap),
      'No se pudieron cargar los cobros del usuario',
    )),
    safe(unwrap(
      sb()
        .from('journal_entries')
        .select('id, concept, entry_date, created_at, status, source_module, created_by, posted_by, voided_by')
        .or(`created_by.eq.${profileId},posted_by.eq.${profileId},voided_by.eq.${profileId}`)
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(cap),
      'No se pudieron cargar los asientos del usuario',
    )),
    safe(unwrap(
      sb()
        .from('cash_sessions')
        .select('id, opened_at, closed_at, opened_by, closed_by, status, cash_register_id, opening_balance, counted_balance')
        .or(`opened_by.eq.${profileId},closed_by.eq.${profileId}`)
        .gte('opened_at', sinceIso)
        .order('opened_at', { ascending: false })
        .limit(200),
      'No se pudieron cargar las cajas del usuario',
    )),
    safe(unwrap(
      sb()
        .from('debit_move_events')
        .select('id, created_at, actor_id, move_type, member_id, holder_name, total_amount, note, payload')
        .eq('actor_id', profileId)
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(200),
      'No se pudieron cargar los débitos del usuario',
    )),
  ]);

  const events = [];

  for (const row of auditRows || []) {
    events.push({
      id: `audit:${row.id}`,
      action: row.action,
      entityType: row.entity_type,
      entityId: row.entity_id,
      payload: row.payload || {},
      createdAt: row.created_at,
      source: 'audit',
    });
  }

  for (const row of payments || []) {
    const member = row.members || {};
    events.push({
      id: `pay:${row.id}`,
      action: 'cobro',
      entityType: 'member_payments',
      entityId: row.id,
      createdAt: row.created_at || row.paid_at,
      source: 'payment',
      payload: {
        amount: row.amount,
        concept: row.concept,
        memberNumber: member.member_number,
        memberName: member.full_name,
        paidAt: row.paid_at,
      },
    });
  }

  for (const row of journals || []) {
    let action = 'journal';
    if (row.voided_by === profileId) action = 'void';
    else if (row.posted_by === profileId && row.created_by !== profileId) action = 'update';
    events.push({
      id: `je:${row.id}:${action}`,
      action,
      entityType: 'journal_entries',
      entityId: row.id,
      createdAt: row.created_at || row.entry_date,
      source: 'journal',
      payload: {
        concept: row.concept,
        status: row.status,
        sourceModule: row.source_module,
      },
    });
  }

  for (const row of sessions || []) {
    if (row.opened_by === profileId && row.opened_at) {
      events.push({
        id: `cash-open:${row.id}`,
        action: 'cash_open',
        entityType: 'cash_sessions',
        entityId: row.id,
        createdAt: row.opened_at,
        source: 'cash',
        payload: {
          amount: row.opening_balance,
          concept: 'Apertura de caja',
          status: row.status,
        },
      });
    }
    if (row.closed_by === profileId && row.closed_at) {
      events.push({
        id: `cash-close:${row.id}`,
        action: 'cash_close',
        entityType: 'cash_sessions',
        entityId: row.id,
        createdAt: row.closed_at,
        source: 'cash',
        payload: {
          amount: row.counted_balance,
          concept: 'Cierre / rendición de caja',
          status: row.status,
        },
      });
    }
  }

  for (const row of debitMoves || []) {
    events.push({
      id: `debit:${row.id}`,
      action: 'debit_move',
      entityType: 'debit_move_events',
      entityId: row.id,
      createdAt: row.created_at,
      source: 'debit',
      payload: {
        ...(row.payload && typeof row.payload === 'object' ? row.payload : {}),
        kind: row.move_type,
        memberNumber: row.member_id,
        memberName: row.holder_name,
        amount: row.total_amount,
        concept: row.note || row.move_type,
      },
    });
  }

  return events.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function listProfileAudit(profileId, { limit = 80 } = {}) {
  if (!isUuid(profileId)) throw new Error('Perfil inválido');
  const rows = await unwrap(
    sb()
      .from('audit_logs')
      .select('id, actor_id, action, entity_type, entity_id, payload, created_at')
      .eq('entity_id', profileId)
      .order('created_at', { ascending: false })
      .limit(limit),
    'No se pudo cargar el historial del perfil'
  );

  const actorIds = [...new Set((rows || []).map((r) => r.actor_id).filter(Boolean))];
  let actorsById = {};
  if (actorIds.length) {
    try {
      const actors = await unwrap(
        sb().from('profiles').select('id, full_name, email, first_name, last_name').in('id', actorIds),
        'No se pudieron cargar actores del historial'
      );
      actorsById = Object.fromEntries((actors || []).map((a) => {
        const name = a.full_name
          || [a.last_name, a.first_name].filter(Boolean).join(' ')
          || a.email
          || a.id;
        return [a.id, name];
      }));
    } catch {
      actorsById = {};
    }
  }

  return (rows || []).map((r) => ({
    id: r.id,
    actorId: r.actor_id,
    actorName: r.actor_id ? (actorsById[r.actor_id] || 'Usuario del sistema') : 'Sistema',
    action: r.action,
    entityType: r.entity_type,
    payload: r.payload || {},
    createdAt: r.created_at,
  }));
}
