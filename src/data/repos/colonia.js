/**
 * Repositorio Colonia — solo tablas/RPC colonia_*. Nunca dues ni outstanding_balance.
 */
import { coloniaSearchPattern } from '../../domain/colonia/coloniaDesk';
import { coloniaMissingCuotaMonths } from '../../domain/colonia/coloniaLedger';
import { isSupabaseConfigured } from '../../lib/supabase';
import { paymentFromRow } from '../mappers';
import { sb } from './shared.js';

function requireCloud() {
  if (!isSupabaseConfigured) {
    const err = new Error('Colonia requiere cloud (Supabase).');
    err.code = 'COLONIA_CLOUD_REQUIRED';
    throw err;
  }
}

function mapRpcMissing(error, fallbackMessage) {
  const code = String(error?.code || '');
  if (code === 'PGRST202' || code === '42883' || code === '42P01') {
    const err = new Error('El módulo Colonia aún no está publicado en la base (migración pendiente).');
    err.code = 'COLONIA_RPC_MISSING';
    throw err;
  }
  throw new Error(error?.message || fallbackMessage);
}

export async function listColoniaSeasons() {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_seasons')
    .select('*')
    .order('enrollment_opens_on', { ascending: false });
  if (error) mapRpcMissing(error, 'No se pudieron cargar temporadas de Colonia');
  return data || [];
}

export async function getColoniaEnrollment(enrollmentId) {
  requireCloud();
  const {data,error}=await sb().from('colonia_enrollments')
    .select('*,student:colonia_students(*),guardian:colonia_guardians(*)')
    .eq('id',enrollmentId).single();
  if(error) mapRpcMissing(error,'No se pudo actualizar la inscripción.');
  return data;
}

export async function coloniaPortalCatalog() {
  requireCloud();
  const {data,error} = await sb().rpc('colonia_portal_catalog');
  if (error) mapRpcMissing(error, 'No se pudo leer el catálogo de Colonia');
  return data;
}

export async function coloniaCheckoutDetails(memberId, enrollmentId) {
  requireCloud();
  const {data,error} = await sb().rpc('colonia_checkout_details', {
    p_member_id: memberId, p_enrollment_id: enrollmentId,
  });
  if (error) mapRpcMissing(error, 'No se pudo leer la cuenta de Colonia');
  return data;
}

export async function listColoniaTariffs(seasonId) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_tariffs')
    .select('*')
    .eq('season_id', seasonId)
    .order('version', { ascending: false });
  if (error) mapRpcMissing(error, 'No se pudieron cargar tarifas');
  return data || [];
}

export async function listColoniaEnrollments(seasonId) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_enrollments')
    .select('*, student:colonia_students(*), guardian:colonia_guardians(*)')
    .eq('season_id', seasonId)
    .order('created_at', { ascending: false });
  if (error) mapRpcMissing(error, 'No se pudieron cargar inscripciones');
  return data || [];
}

export async function listColoniaStudents(seasonId) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_enrollments')
    .select('id, status, plan_key, student:colonia_students(*)')
    .eq('season_id', seasonId);
  if (error) mapRpcMissing(error, 'No se pudieron cargar alumnos');
  return (data || []).map((row) => ({
    enrollmentId: row.id,
    status: row.status,
    planKey: row.plan_key,
    ...(row.student || {}),
  }));
}

export async function upsertColoniaGuardian(payload) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_guardians')
    .upsert(payload)
    .select('*')
    .single();
  if (error) mapRpcMissing(error, 'No se pudo guardar el responsable');
  return data;
}

export async function upsertColoniaStudent(payload) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_students')
    .upsert(payload)
    .select('*')
    .single();
  if (error) mapRpcMissing(error, 'No se pudo guardar el alumno');
  return data;
}

export async function createColoniaEnrollment(payload) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_enrollments')
    .insert(payload)
    .select('*, student:colonia_students(*), guardian:colonia_guardians(*)')
    .single();
  if (error) mapRpcMissing(error, 'No se pudo crear la inscripción');
  return data;
}

export async function listColoniaSiblingGroups(seasonId) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_sibling_groups')
    .select('*')
    .eq('season_id', seasonId)
    .order('created_at', { ascending: false });
  if (error) mapRpcMissing(error, 'No se pudieron cargar grupos de hermanos');
  return data || [];
}

export async function createColoniaSiblingGroup(payload) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_sibling_groups')
    .insert(payload)
    .select('*')
    .single();
  if (error) mapRpcMissing(error, 'No se pudo crear el grupo de hermanos');
  return data;
}

export async function listColoniaCharges(enrollmentId) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_charges')
    .select('*')
    .eq('enrollment_id', enrollmentId)
    .order('created_at', { ascending: false });
  if (error) mapRpcMissing(error, 'No se pudieron cargar cargos');
  return data || [];
}

export async function listColoniaSeasonCharges(seasonId) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_charges')
    .select('*')
    .eq('season_id', seasonId);
  if (error) mapRpcMissing(error, 'No se pudieron cargar los cargos de Colonia');
  return data || [];
}

export async function listColoniaSeasonPayments(seasonId) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_payments')
    .select('*')
    .eq('season_id', seasonId);
  if (error) mapRpcMissing(error, 'No se pudieron cargar los pagos de Colonia');
  return data || [];
}

export async function listColoniaPaymentsForEnrollments(enrollmentIds = []) {
  requireCloud();
  const ids = [...new Set((enrollmentIds || []).filter(Boolean))];
  if (!ids.length) return [];
  const { data, error } = await sb()
    .from('colonia_payments')
    .select('id, enrollment_id, amount, method, status, created_at')
    .in('enrollment_id', ids)
    .order('created_at', { ascending: false })
    .limit(80);
  if (error) mapRpcMissing(error, 'No se pudieron cargar los pagos de Colonia');
  return data || [];
}

export async function listColoniaAttendanceForEnrollments(enrollmentIds = []) {
  requireCloud();
  const ids = [...new Set((enrollmentIds || []).filter(Boolean))];
  if (!ids.length) return [];
  const { data, error } = await sb()
    .from('colonia_attendance')
    .select('id, enrollment_id, day, status, note')
    .in('enrollment_id', ids)
    .order('day', { ascending: false })
    .limit(120);
  if (error) mapRpcMissing(error, 'No se pudo cargar la asistencia de Colonia');
  return data || [];
}

export async function listColoniaPayments(enrollmentId) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_payments')
    .select('*')
    .eq('enrollment_id', enrollmentId)
    .order('created_at', { ascending: false });
  if (error) mapRpcMissing(error, 'No se pudieron cargar pagos');
  return data || [];
}

export async function coloniaEnrollFamily({ seasonId, planKey, guardian, students, memberId = null }) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_enroll_family', {
    p_season_id: seasonId,
    p_plan_key: planKey,
    p_guardian: guardian,
    p_students: students,
    p_member_id: memberId,
  });
  if (error) mapRpcMissing(error, 'No se pudo inscribir el grupo de Colonia');
  return data;
}

export async function coloniaCashReconciliation(enrollmentId) {
  requireCloud();
  const {data,error} = await sb().rpc('colonia_cash_reconciliation',{p_enrollment:enrollmentId});
  if (error) mapRpcMissing(error, 'No se pudo consultar la conciliación');
  return data;
}

export async function coloniaAccountStudents(memberId, enrollmentId, scope) {
  requireCloud();
  const {data,error} = await sb().rpc('mp_colonia_account_students',{p_member:memberId,p_enrollment:enrollmentId,p_scope:scope});
  if (error) mapRpcMissing(error, 'No se pudo consultar la cuenta familiar');
  return data;
}

export async function coloniaAccountReceipt(intentId) {
  requireCloud();
  const {data,error} = await sb().rpc('mp_colonia_receipt',{p_intent:intentId});
  if (error) throw error;
  return {member:data.member,payment:paymentFromRow(data.payment)};
}

export async function coloniaFamilyForEnrollment(enrollmentId, orderId = null) {
  requireCloud();
  const {data, error} = await sb().rpc('colonia_family_for_enrollment', {p_enrollment:enrollmentId, p_order:orderId});
  if (error) mapRpcMissing(error, 'No se pudo leer el cobro familiar');
  return data;
}

export async function coloniaFamilyCandidates(enrollmentId, scope) {
  requireCloud();
  const {data,error} = await sb().rpc('colonia_family_candidates', {p_enrollment:enrollmentId,p_scope:scope});
  if (error) mapRpcMissing(error, 'No se pudieron consultar los saldos familiares');
  return data || [];
}

export async function coloniaPrepareFamilyQr(ids, scope, amount) {
  requireCloud();
  const {data,error} = await sb().rpc('colonia_prepare_family_qr', {p_enrollments:ids,p_scope:scope,p_amount:amount});
  if (error) mapRpcMissing(error, 'No se pudo preparar el cobro familiar');
  return data;
}

export async function coloniaCounterEnroll(requestId, form) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_counter_enroll', {p_request:requestId, p_form:form});
  if (error) mapRpcMissing(error, 'No se pudo registrar el alta y cobro de Colonia');
  return data;
}

export async function coloniaPostCharge({ enrollmentId, concept, planKey, amount, note }) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_post_charge', {
    p_enrollment_id: enrollmentId,
    p_concept: concept,
    p_plan_key: planKey,
    p_amount: amount,
    p_note: note || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo registrar el cargo de Colonia');
  return data;
}

/** Carga la cuota de cada mes ya empezado que todavía no está en la cuenta. */
export async function syncColoniaMonthlyCuotas({ enrollmentId, charges, season, amount }) {
  const missing = coloniaMissingCuotaMonths({ charges, season });
  if (!enrollmentId || !(Number(amount) > 0) || !missing.length) return charges || [];
  for (const month of missing) {
    try {
      await coloniaPostCharge({
        enrollmentId,
        concept: 'colonia_cuota',
        planKey: 'cuota',
        amount,
        note: `Cuota ${month}`,
      });
    } catch (err) {
      const text = String(err?.message || '');
      if (/una vez por grupo|ya está en la cuenta|ya está registrado/i.test(text)) continue;
      throw err;
    }
  }
  return listColoniaCharges(enrollmentId);
}

export async function coloniaRecordPayment({
  enrollmentId,
  method,
  amount,
  status,
  externalReference,
  idempotencyKey,
  operatorName,
  bankId,
  pos,
  interest = 0,
  appliesTo = null,
}) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_record_targeted_payment', {
    p_enrollment_id: enrollmentId,
    p_method: method,
    p_amount: amount,
    p_status: status,
    p_external_reference: externalReference || null,
    p_idempotency_key: idempotencyKey || null,
    p_operator_name: operatorName || null,
    p_bank_id: bankId || null,
    p_pos: pos || null,
    p_interest: Number(interest) > 0 ? Number(interest) : 0,
    p_targets: appliesTo,
  });
  if (error) mapRpcMissing(error, 'No se pudo registrar el pago de Colonia');
  return data;
}

export async function listColoniaAttendance(seasonId, day) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_attendance')
    .select('id, enrollment_id, day, status, note')
    .eq('season_id', seasonId)
    .eq('day', day);
  if (error) mapRpcMissing(error, 'No se pudo cargar la asistencia');
  return data || [];
}

export async function coloniaGateDocument(document, selection=null, operatorName='') {
  requireCloud();
  const {data,error}=await sb().rpc('colonia_gate_document',{
    p_document:document,p_expected:selection?.enrollment_id || null,p_day:selection?.day || null,p_operator:operatorName || null,
  });
  if (error) mapRpcMissing(error,'No se pudo verificar la asistencia de Colonia');
  return data;
}

export async function coloniaMarkPresentFromGate({
  memberUuid,
  memberNumber,
  documentNumber,
  day,
  operatorName,
}) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_mark_present_from_gate', {
    p_member_id: memberUuid || null,
    p_member_number: memberNumber || null,
    p_document_number: documentNumber || null,
    p_day: day || null,
    p_operator_name: operatorName || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo marcar la asistencia de Colonia');
  return data;
}

export async function coloniaUpsertAttendance({ enrollmentId, day, status, operatorName, note }) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_upsert_attendance', {
    p_enrollment_id: enrollmentId,
    p_day: day,
    p_status: status,
    p_operator_name: operatorName || null,
    p_note: note || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo guardar la asistencia');
  return data;
}

export async function coloniaDashboardStats(seasonId) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_dashboard_stats', {
    p_season_id: seasonId,
  });
  if (error) mapRpcMissing(error, 'No se pudo cargar el resumen de Colonia');
  return data || {};
}

export async function listColoniaGroups(seasonId) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_groups')
    .select('*')
    .eq('season_id', seasonId)
    .order('name');
  if (error) mapRpcMissing(error, 'No se pudieron cargar grupos');
  return data || [];
}

export async function listColoniaActivities(seasonId) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_activities')
    .select('*')
    .eq('season_id', seasonId)
    .order('activity_date', { ascending: true });
  if (error) mapRpcMissing(error, 'No se pudieron cargar actividades');
  return data || [];
}

export async function updateColoniaSeason(id, patch) {
  requireCloud();
  const { data, error } = await sb()
    .from('colonia_seasons')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select('*')
    .single();
  if (error) mapRpcMissing(error, 'No se pudo actualizar la temporada');
  return data;
}

export async function coloniaCancelEnrollment(enrollmentId, reason) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_cancel_enrollment', {
    p_enrollment_id: enrollmentId,
    p_reason: reason || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo cancelar la inscripción');
  return data;
}

export async function coloniaUpdateEnrollment({ enrollmentId, planKey, status, groupId, observations }) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_update_enrollment', {
    p_enrollment_id: enrollmentId,
    p_plan_key: planKey || null,
    p_status: status || null,
    p_group_id: groupId || null,
    p_observations: observations || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo actualizar la inscripción');
  return data;
}

export async function coloniaVoidCharge(chargeId, reason) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_void_charge', {
    p_charge_id: chargeId,
    p_reason: reason,
  });
  if (error) mapRpcMissing(error, 'No se pudo anular el cargo');
  return data;
}

export async function coloniaConfirmPayment(paymentId, operatorName) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_confirm_payment', {
    p_payment_id: paymentId,
    p_operator_name: operatorName || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo confirmar el pago');
  return data;
}

export async function coloniaSetAuthorization({
  enrollmentId, kind, granted, activityId, grantedByName, note,
}) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_set_authorization', {
    p_enrollment_id: enrollmentId,
    p_kind: kind,
    p_granted: Boolean(granted),
    p_activity_id: activityId || null,
    p_granted_by_name: grantedByName || null,
    p_note: note || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo registrar la autorización');
  return data;
}

export async function coloniaCreateGroup({ seasonId, name, ageFrom, ageTo, capacity, leadName }) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_create_group', {
    p_season_id: seasonId,
    p_name: name,
    p_age_from: ageFrom ?? null,
    p_age_to: ageTo ?? null,
    p_capacity: capacity ?? null,
    p_lead_name: leadName || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo crear el grupo');
  return data;
}

export async function coloniaCreateActivity({
  seasonId, kind, title, activityDate, place, leadName, notes,
}) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_create_activity', {
    p_season_id: seasonId,
    p_kind: kind,
    p_title: title,
    p_activity_date: activityDate || null,
    p_place: place || null,
    p_lead_name: leadName || null,
    p_notes: notes || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo crear la actividad');
  return data;
}

export async function listColoniaStudentHealth(studentIds) {
  requireCloud();
  const ids = [...new Set((studentIds || []).filter(Boolean))];
  if (!ids.length) return [];
  const { data, error } = await sb()
    .from('colonia_student_health')
    .select('student_id, allergies, health_notes')
    .in('student_id', ids);
  if (error) mapRpcMissing(error, 'No se pudieron cargar datos de salud');
  return data || [];
}

export async function coloniaUpsertStudentHealth({
  studentId, healthNotes, allergies, medications,
}) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_upsert_student_health', {
    p_student_id: studentId,
    p_health_notes: healthNotes || null,
    p_allergies: allergies || null,
    p_medications: medications || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo guardar datos de salud');
  return data;
}

/** Inscripciones Colonia visibles desde ficha / portal del socio (RPC). */
export async function coloniaListForMember(memberId) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_list_for_member', {
    p_member_id: memberId,
  });
  if (error) mapRpcMissing(error, 'No se pudo consultar Colonia del socio');
  return data || { ok: true, enrollments: [] };
}

/** Solicitud de inscripción desde Mi cuenta (idempotente). */
export async function coloniaSubmitPortalEnrollment({
  seasonId, student, guardian, planKey, memberId, idempotencyKey,
}) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_submit_portal_enrollment', {
    p_season_id: seasonId,
    p_student: student,
    p_guardian: guardian,
    p_plan_key: planKey,
    p_member_id: memberId,
    p_idempotency_key: idempotencyKey || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo enviar la solicitud de Colonia');
  return data;
}

/** Aviso de transferencia Colonia desde portal (queda pending). */
export async function coloniaReportPortalTransfer({
  enrollmentId, amount, externalReference, receiptUrl, idempotencyKey,
}) {
  requireCloud();
  const { data, error } = await sb().rpc('colonia_report_portal_transfer', {
    p_enrollment_id: enrollmentId,
    p_amount: amount,
    p_external_reference: externalReference,
    p_receipt_url: receiptUrl || null,
    p_idempotency_key: idempotencyKey || null,
  });
  if (error) mapRpcMissing(error, 'No se pudo informar la transferencia de Colonia');
  return data;
}

function quoteIlike(pattern) {
  return `"${String(pattern).replace(/"/g, '')}"`;
}

/** Busca inscriptos de la temporada por nombre, DNI, socio, responsable o teléfono. */
export async function searchColoniaEnrollments({ seasonId, query, limit = 40, offset = 0 } = {}) {
  requireCloud();
  const q = String(query || '').trim();
  if (!q || !seasonId) return [];
  const pattern = coloniaSearchPattern(q);
  const digits = q.replace(/\D/g, '');
  const studentFilters = [];
  const guardianFilters = [];
  if (pattern) {
    studentFilters.push(`full_name.ilike.${quoteIlike(pattern)}`);
    guardianFilters.push(`full_name.ilike.${quoteIlike(pattern)}`);
  }
  if (digits.length >= 3) {
    studentFilters.push(`document_number.ilike.${quoteIlike(`%${digits}%`)}`);
    studentFilters.push(`member_number.ilike.${quoteIlike(`%${digits}%`)}`);
    guardianFilters.push(`document_number.ilike.${quoteIlike(`%${digits}%`)}`);
  }
  if (digits.length >= 6) {
    guardianFilters.push(`phone.ilike.${quoteIlike(`%${digits}%`)}`);
  }
  if (!studentFilters.length && !guardianFilters.length) return [];

  const [students, guardians] = await Promise.all([
    studentFilters.length
      ? sb().from('colonia_students').select('id').or(studentFilters.join(',')).limit(80)
      : Promise.resolve({ data: [], error: null }),
    guardianFilters.length
      ? sb().from('colonia_guardians').select('id').or(guardianFilters.join(',')).limit(80)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (students.error) mapRpcMissing(students.error, 'No se pudo buscar alumnos de Colonia');
  if (guardians.error) mapRpcMissing(guardians.error, 'No se pudo buscar responsables de Colonia');

  const studentIds = (students.data || []).map((row) => row.id).filter(Boolean);
  const guardianIds = new Set((guardians.data || []).map((row) => row.id).filter(Boolean));
  if (studentIds.length) {
    const { data: links, error: linkError } = await sb()
      .from('colonia_enrollments')
      .select('guardian_id')
      .eq('season_id', seasonId)
      .in('student_id', studentIds);
    if (linkError) mapRpcMissing(linkError, 'No se pudo buscar el grupo de Colonia');
    for (const row of links || []) {
      if (row.guardian_id) guardianIds.add(row.guardian_id);
    }
  }
  const guardianList = [...guardianIds];
  if (!studentIds.length && !guardianList.length) return [];

  let request = sb()
    .from('colonia_enrollments')
    .select('*, student:colonia_students(*), guardian:colonia_guardians(*)')
    .eq('season_id', seasonId)
    .order('created_at', { ascending: false });
  if (studentIds.length && guardianList.length) {
    request = request.or(`student_id.in.(${studentIds.join(',')}),guardian_id.in.(${guardianList.join(',')})`);
  } else if (studentIds.length) {
    request = request.in('student_id', studentIds);
  } else {
    request = request.in('guardian_id', guardianList);
  }
  const from = Math.max(0, Number(offset) || 0);
  const size = Math.min(80, Math.max(1, Number(limit) || 40));
  const { data, error } = await request.range(from, from + size - 1);
  if (error) mapRpcMissing(error, 'No se pudo buscar en Colonia');
  return data || [];
}
