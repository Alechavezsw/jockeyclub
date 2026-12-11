import { memberFromRow } from '../mappers';
import { unwrap } from '../errors';
import { publishMemberDataChange } from '../memberDataEvents';
import { invalidateMemberSearchCache } from './members';
import { isUuid, sb } from './shared';

function mapFeeLine(row) {
  return {
    ...row,
    id: row.id,
    accountId: row.account_id ?? row.accountId,
    memberNumber: row.member_number ?? row.memberNumber,
    memberName: row.member_name ?? row.memberName,
    date: row.line_date ?? row.date ?? null,
    dateLabel: row.date_label ?? row.dateLabel ?? '',
    collectedAt: row.collected_at ?? row.collectedAt ?? null,
    collectedAtLabel: row.collected_at_label ?? row.collectedAtLabel ?? '',
    type: row.type_label ?? row.type ?? '',
    amount: Number(row.amount) || 0,
    collected: Number(row.collected) || 0,
    pending: Number(row.pending) || 0,
  };
}

/** Padrón operativo completo: incluye cargos reales aun si falta la categoría. */
export async function listTennisMemberAccounts() {
  const rows = [];
  const pageSize = 500;
  for (let from = 0; ; from += pageSize) {
    // La RPC ordena por número de socio; cada página queda bajo el límite API.
    const batch = await unwrap(
      sb().rpc('list_tennis_member_accounts').range(from, from + pageSize - 1),
      'No se pudo leer el padrón de tenis',
    );
    if (!Array.isArray(batch)) throw new Error('No se pudo verificar el padrón de tenis.');
    rows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return rows.map(row => {
    if (!row?.member_id || !row?.member_number || !Array.isArray(row.fee_ledger_lines)) {
      throw new Error('El padrón de tenis devolvió una cuenta incompleta.');
    }
    return {
      memberDbId: row.member_id,
      memberNumber: String(row.member_number),
      tennisBillingOwner: row.tennis_billing_owner || null,
      feeLedgerLines: row.fee_ledger_lines.map(mapFeeLine),
    };
  });
}

/** El servidor agrega el abono y su primer mes en una sola operación. */
export async function enrollTennisMember({ memberDbId, idempotencyKey }) {
  if (!isUuid(memberDbId)) throw new Error('Seleccioná un socio del padrón.');
  if (!String(idempotencyKey || '').trim()) throw new Error('Falta identificar el alta de tenis.');
  const result = await unwrap(
    sb().rpc('enroll_tennis_member', {
      p_member_id: memberDbId,
      p_idempotency_key: idempotencyKey,
    }),
    'No se pudo agregar el socio a tenis',
  );
  if (!result?.member || result.member.id !== memberDbId) {
    throw new Error('El alta no devolvió la ficha del socio. Actualizá antes de reintentar.');
  }
  const member = memberFromRow(result.member);
  // El alta no vuelve a leer los comprobantes ni el grupo: no vaciar esos datos
  // al integrar una respuesta financiera en el padrón que ya está abierto.
  delete member.paymentHistory;
  if (!Object.hasOwn(result.member, 'member_adherents')) delete member.adherents;
  if (Array.isArray(result.feeLedgerLines)) {
    member.feeLedgerLines = result.feeLedgerLines.map(mapFeeLine);
  }
  invalidateMemberSearchCache();
  publishMemberDataChange('members', { new: result.member });
  return {
    ...result,
    member,
    amount: Number(result.amount) || 0,
    alreadyEnrolled: result.alreadyEnrolled === true,
    createdCharge: result.createdCharge === true,
  };
}
