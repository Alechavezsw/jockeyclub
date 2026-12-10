/**
 * Reconciliación de débito automático contra Mercado Pago.
 *
 * Si MP no avisa (eventos de suscripción apagados en el panel de Webhooks o
 * un aviso perdido), la adhesión queda en `pending` para siempre y los
 * débitos del mes no se anotan. Esto le pregunta a MP el estado real de cada
 * adhesión abierta y trae sus débitos, con la misma liquidación del webhook.
 */

const OPEN = ['pending', 'in_process', 'authorized', 'approved'];
const ACTIVE = new Set(['authorized', 'approved']);

function lower(value) {
  return String(value || '').trim().toLowerCase();
}

function message(err, fallback) {
  return err instanceof Error ? err.message : fallback;
}

export async function reconcileSubscriptions({
  admin,
  mpGet,
  settleCharge,
  preapprovalIds = [],
  limit = 60,
}) {
  const results = [];
  const ids = (preapprovalIds || []).map((id) => String(id || '').trim()).filter(Boolean);

  let query = admin
    .from('mp_intents')
    .select('id, kind, status, member_id, member_number, preapproval_id, created_at')
    .eq('kind', 'subscription')
    .in('status', OPEN)
    .not('preapproval_id', 'is', null);
  if (ids.length) query = query.in('preapproval_id', ids);
  const { data: adhesions, error } = await query
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [{ subscriptions: true, error: error.message || 'No se pudieron leer las adhesiones.' }];

  for (const adhesion of adhesions || []) {
    const preapprovalId = String(adhesion.preapproval_id || '').trim();
    const row = { intentId: adhesion.id, preapprovalId, before: lower(adhesion.status) };
    results.push(row);
    try {
      const pre = await mpGet(`/preapproval/${encodeURIComponent(preapprovalId)}`);
      if (String(pre?.external_reference || '') !== String(adhesion.id)) {
        row.skipped = true;
        row.reason = 'preapproval-de-otra-adhesion';
        continue;
      }
      const remote = lower(pre?.status);
      row.remote = remote;
      let effective = row.before;
      if (remote && remote !== row.before) {
        const { data, error: rpcError } = await admin.rpc('apply_mp_subscription', {
          p_intent_id: adhesion.id,
          p_preapproval_id: preapprovalId,
          p_status: remote,
        });
        if (rpcError) {
          row.error = rpcError.message || 'No se pudo actualizar la adhesión.';
          continue;
        }
        row.adhesion = data || null;
        if (!data?.ignored) effective = lower(data?.adhesion || remote);
      }
      row.after = effective;
      if (!ACTIVE.has(effective)) continue;

      const search = await mpGet(
        `/authorized_payments/search?preapproval_id=${encodeURIComponent(preapprovalId)}`,
      );
      const found = Array.isArray(search?.results) ? search.results : [];
      row.charges = [];
      for (const item of found) {
        const remoteId = String(item?.id || '').trim();
        if (!remoteId) continue;
        try {
          const pay = await mpGet(`/authorized_payments/${encodeURIComponent(remoteId)}`);
          if (String(pay?.preapproval_id || '') !== preapprovalId) {
            row.charges.push({ remoteId, skipped: true, reason: 'debito-de-otra-adhesion' });
            continue;
          }
          const settled = await settleCharge(remoteId, pay);
          row.charges.push({ remoteId, http: settled?.http, ...(settled?.body || {}) });
        } catch (err) {
          row.charges.push({ remoteId, error: message(err, 'No se pudo leer el débito.') });
        }
      }
    } catch (err) {
      row.error = message(err, 'No se pudo consultar la adhesión en Mercado Pago.');
    }
  }
  return results;
}
