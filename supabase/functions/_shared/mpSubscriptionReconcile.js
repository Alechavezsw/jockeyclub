/**
 * Reconciliación de débito automático contra Mercado Pago.
 *
 * Si MP no avisa (eventos de suscripción apagados en el panel de Webhooks o
 * un aviso perdido), la adhesión queda en `pending` para siempre y los
 * débitos del mes no se anotan. Esto le pregunta a MP el estado real de cada
 * adhesión abierta y trae sus débitos, con la misma liquidación del webhook.
 */

import { listRemoteSubscriptionCharges, loadSubscriptionIntents } from './mpSubscriptionInspect.js';
import { hydrateSubscriptionPayment } from './mpSubscriptionPayment.js';

const ACTIVE = new Set(['authorized', 'approved']);
const CLOSED = new Set(['paused', 'cancelled']);
// Débitos ya cerrados: acreditados o con el aviso de falla ya enviado.
const SETTLED_FAILURE = new Set(['rejected', 'cancelled']);

function lower(value) {
  return String(value || '').trim().toLowerCase();
}

function message(err, fallback) {
  return err instanceof Error ? err.message : fallback;
}

/** Todas las adhesiones abiertas, de a páginas, para no dejar afuera las viejas. */
async function openAdhesions(admin, ids) {
  const rows = await loadSubscriptionIntents(admin, {
    preapprovalIds: ids, includeClosed: ids.length > 0,
  });
  return rows.filter((row) => String(row.preapproval_id || '').trim());
}

/** Débito ya anotado en Connect, o null. */
async function recordedCharge(admin, remoteId) {
  const { data } = await admin
    .from('mp_intents')
    .select('id, status, applied_at')
    .contains('meta', { authorized_payment_id: remoteId })
    .maybeSingle();
  return data || null;
}

/**
 * Un débito acreditado no se vuelve a liquidar. Uno fallido ya avisado no se
 * vuelve a avisar mientras MP siga dando la misma falla; si MP lo reintenta y
 * cambia de estado, se liquida de nuevo.
 */
function alreadyHandled(recorded, pay) {
  if (!recorded) return '';
  if (recorded.applied_at) return 'debito-ya-acreditado';
  const status = lower(recorded.status);
  if (SETTLED_FAILURE.has(status) && lower(pay?.payment?.status) === status) return 'debito-fallido-ya-avisado';
  return '';
}

export async function reconcileSubscriptions({
  admin,
  mpGet,
  settleCharge,
  preapprovalIds = [],
}) {
  const results = [];
  const ids = (preapprovalIds || []).map((id) => String(id || '').trim()).filter(Boolean);

  let adhesions;
  try {
    adhesions = await openAdhesions(admin, ids);
  } catch (err) {
    return [{ error: message(err, 'No se pudieron leer las adhesiones.') }];
  }

  for (const adhesion of adhesions) {
    const preapprovalId = String(adhesion.preapproval_id || '').trim();
    const row = { intentId: adhesion.id, preapprovalId, before: lower(adhesion.status) };
    results.push(row);
    try {
      const pre = await mpGet(`/preapproval/${encodeURIComponent(preapprovalId)}`);
      if (String(pre?.id || '') !== preapprovalId || String(pre?.external_reference || '') !== String(adhesion.id)) {
        row.skipped = true;
        row.reason = 'preapproval-de-otra-adhesion';
        continue;
      }
      const remote = lower(pre?.status);
      row.remote = remote;
      let effective = row.before;
      // Una baja o pausa local nunca se reactiva por un barrido de conciliación.
      if (CLOSED.has(row.before)) {
        row.after = row.before;
        row.skipped = true;
        row.requiresReview = remote !== row.before;
        row.reason = 'adhesion-cerrada-protegida';
        continue;
      }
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
        if (data?.ignored) {
          row.after = effective;
          row.requiresReview = true;
          row.reason = data.reason || 'estado-no-conciliado';
          continue;
        }
        effective = lower(data?.adhesion || remote);
      }
      row.after = effective;
      if (!ACTIVE.has(effective)) continue;

      const found = await listRemoteSubscriptionCharges(mpGet, preapprovalId);
      row.charges = [];
      for (const item of found) {
        const remoteId = String(item?.id || '').trim();
        if (!remoteId) continue;
        try {
          const recorded = await recordedCharge(admin, remoteId);
          if (recorded?.applied_at) {
            row.charges.push({ remoteId, skipped: true, reason: 'debito-ya-acreditado' });
            continue;
          }
          const invoice = await mpGet(`/authorized_payments/${encodeURIComponent(remoteId)}`);
          if (String(invoice?.id || '') !== remoteId || String(invoice?.preapproval_id || '') !== preapprovalId) {
            row.charges.push({ remoteId, skipped: true, reason: 'debito-de-otra-adhesion' });
            continue;
          }
          const done = alreadyHandled(recorded, invoice);
          if (done) {
            row.charges.push({ remoteId, skipped: true, reason: done });
            continue;
          }
          const pay = await hydrateSubscriptionPayment({
            mpGet, pay: invoice, remoteId, preapprovalId, intentId: adhesion.id,
          });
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
