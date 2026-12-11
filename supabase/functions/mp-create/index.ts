import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { memberMayOperate } from "../_shared/operationalMember.ts";
import { authorizeMpCounterDiscount, isTennisCharge } from "../_shared/mpSettlement.js";
import { approvedPoolGuestCheckout } from "../_shared/mpPoolGuestCheckout.js";
import {
  MP_COMBINED_SCOPE,
  MP_POOL_ACCOUNT_SCOPE,
  MP_COLONIA_ACCOUNT_SCOPE,
  MP_TENNIS_SCOPE,
  normalizeMpCombinedCharge,
  overlapsMpReconciliation,
  assertMpCombinedAgainstLedger,
} from "../_shared/mpCombinedCharge.js";
import {
  confirmedPreapprovalAmount,
  preapprovalAmountUpdate,
  preapprovalOwnedByIntent,
  subscriptionAmountDrift,
  subscriptionBillingDay,
  subscriptionTariffMayUpdate,
} from "../_shared/mpSubscriptionRules.js";
import { adhesionRestartReason, normalizePayerEmail, payerEmailProblem } from "../_shared/mpSubscriptionPayer.js";
import { inspectSubscriptions } from "../_shared/mpSubscriptionInspect.js";
import { subscriptionAdminRequest, subscriptionAdminAllowed, subscriptionPreparationQuote } from "../_shared/mpSubscriptionAdmin.js";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ALLOWED_ORIGINS = new Set([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "https://jockeyclubsj.com.ar",
  "https://www.jockeyclubsj.com.ar",
]);

/** Mercado Pago exige external_id alfanumérico (sin guiones). */
const STORE_EXTERNAL_ID = "jcsjsede";

function json(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

type CheckoutReceipt = {
  id: string; kind: string; amount: number; status: string;
  applied_at?: string | null; provider_payment_id?: string | null;
  meta?: { reconciliationState?: string; reservation_id?: string; coloniaFamilyId?: string } | null;
};

function receivedPayment(row: CheckoutReceipt, channel: string, relatedPayment = false) {
  return json(200, {
    id: row.id, kind: row.kind, channel, status: row.status, amount: row.amount,
    ...(relatedPayment ? { relatedPayment: true } : {}),
    appliedAt: row.applied_at || null, providerPaymentId: row.provider_payment_id || null,
    reconciliationPending: !row.applied_at && row.meta?.reconciliationState === "pending",
    reservationId: row.meta?.reservation_id || null, initPoint: null, qrData: null,
  });
}

const receiptFields = "id,kind,amount,status,applied_at,provider_payment_id,meta";

function money(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

/** Meses abiertos para que el cobro entre en la cuota más vieja. */
function duesScheduleOf(raw: unknown) {
  if (!Array.isArray(raw)) return undefined;
  const rows: Array<{ dueOn: string; capital: number; lateBase: number }> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const dueOn = String((item as { dueOn?: unknown }).dueOn || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn) || dueOn <= "1900-01-10") continue;
    const capital = Math.round(Number((item as { capital?: unknown }).capital) * 100) / 100;
    let lateBase = Math.round(Number((item as { lateBase?: unknown }).lateBase ?? capital) * 100) / 100;
    if (!Number.isFinite(capital) || capital <= 0 || capital > 5000000) continue;
    if (!Number.isFinite(lateBase) || lateBase < 0) lateBase = 0;
    if (lateBase > capital) lateBase = capital;
    rows.push({ dueOn, capital, lateBase });
    if (rows.length >= 24) break;
  }
  rows.sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  return rows.length ? rows : undefined;
}

function moneyText(value: number) {
  return value.toFixed(2);
}

const PORTAL_WWW = "https://www.jockeyclubsj.com.ar";
const PORTAL_APEX = "https://jockeyclubsj.com.ar";

function originOf(raw: unknown, fallback: string) {
  const next = String(raw || "").trim().replace(/\/+$/, "");
  if (/jockeyclubsj\.org/i.test(next)) return PORTAL_WWW;
  return ALLOWED_ORIGINS.has(next) ? next : fallback.replace(/\/+$/, "");
}

function accountOrigin(origin: string) {
  if (origin === PORTAL_APEX) return PORTAL_WWW;
  return origin;
}

function titleOf(kind: string) {
  if (kind === "pool") return "Canon pileta · Jockey Club San Juan";
  if (kind === "subscription") return "Suscripción cuota social · Jockey Club San Juan";
  if (kind === "booking" || kind === "reservation") return "Seña reserva · Jockey Club San Juan";
  if (kind === "colonia") return "Colonia de Verano · Jockey Club San Juan";
  return "Cuota social · Jockey Club San Juan";
}

function channelOf(kind: string, raw: unknown) {
  const next = String(raw || "").trim();
  if (kind === "subscription" || next === "subscription") return "subscription";
  if (next === "onsite") return "onsite";
  return "online";
}

function isDeliverableEmail(value: unknown) {
  const email = String(value || "").trim();
  if (!email.includes("@")) return false;
  const lower = email.toLowerCase();
  if (lower.includes("@lila-jockey")) return false;
  if (lower.endsWith("@jockeyclubsj.com")) return false;
  return true;
}

function firstDeliverableEmail(...candidates: unknown[]) {
  return String(candidates.find((value) => isDeliverableEmail(value)) || "").trim();
}

function dniOf(value: unknown) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 11 ? digits : "";
}

function memberSelect() {
  return "id, member_number, full_name, email, profile_id, outstanding_balance, document_number, tier, status, meta";
}

// UUID de contenido (v8) para que dos pestañas compartan la intención de la misma cotización.
async function accountIntentId(key: unknown[]) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(key)))).slice(0,16);
  bytes[6]=(bytes[6]&15)|128;
  bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,byte=>byte.toString(16).padStart(2,"0")).join("");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}

async function mpJson(path: string, token: string, init: { method?: string; body?: Record<string, unknown>; idempotencyKey?: string } = {}) {
  const method = init.method || "GET";
  const res = await fetch(`https://api.mercadopago.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(method !== "GET" ? { "X-Idempotency-Key": init.idempotencyKey || crypto.randomUUID() } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = String(data?.message || data?.error || data?.cause?.[0]?.description || `Mercado Pago ${res.status}`);
    throw new Error(msg);
  }
  return data as Record<string, unknown>;
}

function firstId(payload: unknown) {
  if (payload && typeof payload === "object" && "id" in payload && (payload as { id?: unknown }).id != null) {
    return String((payload as { id: unknown }).id);
  }
  const rows = Array.isArray((payload as { results?: unknown[] } | null)?.results)
    ? (payload as { results: unknown[] }).results
    : [];
  const first = rows[0];
  if (first && typeof first === "object" && first !== null && "id" in first) {
    return String((first as { id: unknown }).id);
  }
  return "";
}

function storeRows(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as { results?: unknown[]; stores?: unknown[] };
  const rows = Array.isArray(root.results)
    ? root.results
    : Array.isArray(root.stores)
      ? root.stores
      : [];
  return rows.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object");
}

function pickStore(payload: unknown): { id: string; externalId: string } | null {
  if (payload && typeof payload === "object" && "id" in payload && (payload as { id?: unknown }).id != null) {
    const row = payload as { id: unknown; external_id?: unknown };
    return {
      id: String(row.id),
      externalId: String(row.external_id || STORE_EXTERNAL_ID).replace(/[^a-zA-Z0-9]/g, "") || STORE_EXTERNAL_ID,
    };
  }
  const rows = storeRows(payload);
  const match = rows.find((row) => {
    const external = String(row.external_id || "").replace(/[^a-zA-Z0-9]/g, "");
    return external === STORE_EXTERNAL_ID || /jockey/i.test(String(row.name || ""));
  }) || rows[0];
  if (!match?.id) return null;
  const externalId = String(match.external_id || STORE_EXTERNAL_ID).replace(/[^a-zA-Z0-9]/g, "") || STORE_EXTERNAL_ID;
  return { id: String(match.id), externalId };
}

async function ensureCashRegister(token: string, posId: string) {
  const listed = await mpJson(`/pos?external_id=${encodeURIComponent(posId)}`, token).catch(() => null);
  if (firstId(listed)) return posId;

  const me = await mpJson("/users/me", token);
  const userId = String(me.id || "");
  if (!userId) throw new Error("No se pudo leer la cuenta vendedora de Mercado Pago.");

  const searchStore = async (externalId?: string) => {
    const qs = externalId ? `?external_id=${encodeURIComponent(externalId)}` : "";
    return mpJson(`/users/${userId}/stores/search${qs}`, token).catch(() => null);
  };

  let store = pickStore(await searchStore(STORE_EXTERNAL_ID));
  if (!store) store = pickStore(await searchStore());

  if (!store) {
    try {
      const createdStore = await mpJson(`/users/${userId}/stores`, token, {
        method: "POST",
        body: {
          name: "Jockey Club San Juan",
          external_id: STORE_EXTERNAL_ID,
          location: {
            street_name: "Republica del Libano",
            street_number: "1799",
            city_name: "Rivadavia",
            state_name: "San Juan",
            latitude: -31.5317,
            longitude: -68.5947,
            reference: "Sede Rivadavia",
          },
        },
      });
      store = pickStore(createdStore);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (!/already|existe|duplicate|external_id/i.test(msg)) throw err;
      store = pickStore(await searchStore(STORE_EXTERNAL_ID)) || pickStore(await searchStore());
    }
  }
  if (!store?.id) throw new Error("No se pudo abrir la sucursal de Mercado Pago.");

  // Releer la sucursal para usar el external_id real que tiene Mercado Pago.
  const confirmed = pickStore(await searchStore(store.externalId))
    || pickStore(await searchStore())
    || store;
  const storeIdNum = Number(confirmed.id);
  const externalStoreId = confirmed.externalId || STORE_EXTERNAL_ID;

  try {
    await mpJson("/pos", token, {
      method: "POST",
      body: {
        name: "Caja sede",
        fixed_amount: true,
        store_id: Number.isFinite(storeIdNum) ? storeIdNum : confirmed.id,
        external_store_id: externalStoreId,
        external_id: posId,
        category: 621102,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    // Si el external_store_id no matchea, reintentar solo con store_id.
    if (!/external store id|external_store_id/i.test(msg)) throw err;
    await mpJson("/pos", token, {
      method: "POST",
      body: {
        name: "Caja sede",
        fixed_amount: true,
        store_id: Number.isFinite(storeIdNum) ? storeIdNum : confirmed.id,
        external_id: posId,
        category: 621102,
      },
    });
  }
  return posId;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
    const token = Deno.env.get("MP_ACCESS_TOKEN") || "";
    const site = Deno.env.get("SITE_URL") || PORTAL_WWW;
    if (!supabaseUrl || !serviceKey || !anonKey) return json(500, { error: "Falta la configuración de Supabase." });
    if (!token) return json(503, { error: "Falta MP_ACCESS_TOKEN en las secretas de Supabase." });

    const authHeader = req.headers.get("Authorization") || "";
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: authData, error: authErr } = await userClient.auth.getUser();
    const user = authData?.user;
    if (authErr || !user) return json(401, { error: "No autenticado" });

    let body = await req.json().catch(() => ({}));
    let preparedSubscription: { amount: number; period: string; dueOn: string; sourceIntent: string; actorId: string; memberId: string } | null = null;
    if (body?.action === "subscription_prepare") {
      const checks = await Promise.all([
        userClient.rpc("has_staff_access"),
        userClient.rpc("has_capability", { p_capability: "payments.collect" }),
        userClient.rpc("has_capability", { p_capability: "dues.liquidate" }),
      ]);
      if (checks[0].error || checks[0].data !== true || !checks.slice(1).some(check => !check.error && check.data === true)) {
        return json(403, { error: "No tenés permiso para preparar una adhesión." });
      }
      const id = String(body.intentId || "");
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return json(400, { error: "Seleccioná una adhesión válida." });
      const payerEmail = normalizePayerEmail(body.payerEmail);
      const emailProblem = payerEmailProblem(payerEmail);
      if (emailProblem) return json(400, { error: emailProblem });
      const prepAdmin = createClient(supabaseUrl, serviceKey);
      const old = await prepAdmin.from("mp_intents").select("id,member_id,member_number,preapproval_id,init_point,status")
        .eq("id", id).eq("kind", "subscription").maybeSingle();
      if (old.error || !old.data?.member_id) return json(409, { error: "No se pudo recuperar la adhesión del socio." });
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(new Date());
      const period = today.slice(0, 7);
      const reads = await Promise.all([
        prepAdmin.from("members").select(memberSelect()).eq("id", old.data.member_id).maybeSingle(),
        prepAdmin.from("app_settings").select("value").eq("key", "member_tiers").maybeSingle(),
        prepAdmin.from("member_dues_periods").select("due_on,capital_open").eq("member_id", old.data.member_id).gt("capital_open", 0),
        prepAdmin.from("fee_ledger_lines").select("line_date,type_label,pending").eq("member_number", old.data.member_number).gt("pending", 0),
        prepAdmin.rpc("member_social_month_fully_covered", { p_member_id: old.data.member_id, p_period_ym: period }),
      ]);
      if (reads.some(read => read.error)) return json(503, { error: "No se pudo verificar la cuota antes de preparar el enlace." });
      const targetMember = reads[0].data;
      if (!memberMayOperate(targetMember)) return json(409, { error: "La ficha no está operativa." });
      try {
        preparedSubscription = {
          ...subscriptionPreparationQuote({
            member: targetMember, tariffs: reads[1].data?.value,
            periods: reads[2].data, ledger: reads[3].data, covered: reads[4].data, period,
          }),
          sourceIntent: id, actorId: user.id, memberId: old.data.member_id,
        };
      } catch (err) {
        return json(409, { error: err instanceof Error ? err.message : "La cuota necesita revisión." });
      }
      const recovery = await prepAdmin.rpc("assert_social_recovery_checkout", {
        p_member_id: old.data.member_id,
        p_items: [{ scope: "cuota_social", dueOn: preparedSubscription.dueOn }],
        p_subscription: true,
      });
      if (recovery.error) return json(recovery.error.code === "P0001" ? 409 : 503, {
        error: recovery.error.message || "No se pudo verificar el período social.",
      });
      if (old.data.preapproval_id) {
        const remote = await mpJson(`/preapproval/${encodeURIComponent(old.data.preapproval_id)}`, token);
        if (!preapprovalOwnedByIntent(remote, { preapprovalId: old.data.preapproval_id, intentId: id })) {
          return json(409, { error: "Mercado Pago no confirmó esta adhesión." });
        }
        if (String(remote.status).toLowerCase() !== "cancelled") {
          return json(409, { error: "La adhesión anterior no está cancelada. Consultá su estado y usá el enlace vigente." });
        }
      } else if (!["pending", "rejected", "cancelled"].includes(String(old.data.status))) {
        return json(409, { error: "El estado de la adhesión requiere revisión." });
      }
      // Se descartan importes, miembros y estados aportados por el navegador.
      body = {
        kind: "subscription", channel: "subscription", memberNumber: old.data.member_number,
        amount: preparedSubscription.amount, payerEmail, restartAdhesion: true,
      };
    }
    if (["subscription_inspect", "subscription_reconcile"].includes(String(body?.action || ""))) {
      let request;
      try {
        request = subscriptionAdminRequest(body);
      } catch (err) {
        return json(400, { error: err instanceof Error ? err.message : "Solicitud inválida." });
      }
      const staff = await userClient.rpc("has_staff_access");
      const permissions = request.action === "subscription_reconcile"
        ? await Promise.all([
          userClient.rpc("has_capability", { p_capability: "payments.collect" }),
          userClient.rpc("has_capability", { p_capability: "dues.liquidate" }),
        ])
        : [];
      if (!subscriptionAdminAllowed(request.action, {
        staff: !staff.error && staff.data === true,
        collect: permissions.some(result => !result.error && result.data === true),
      })) return json(403, { error: "No tenés permiso para consultar o conciliar suscripciones." });

      const subscriptionAdmin = createClient(supabaseUrl, serviceKey);
      let selected = [];
      if (request.intentIds.length) {
        const read = await subscriptionAdmin.from("mp_intents")
          .select("id,member_number,preapproval_id")
          .eq("kind", "subscription").in("id", request.intentIds);
        if (read.error) return json(503, { error: "No se pudieron verificar las adhesiones seleccionadas." });
        selected = read.data || [];
        if (selected.length !== request.intentIds.length) {
          return json(409, { error: "Cambió la selección de suscripciones. Actualizá la lista." });
        }
      }
      if (request.action === "subscription_inspect") {
        return json(200, await inspectSubscriptions({
          admin: subscriptionAdmin,
          mpGet: (path: string) => mpJson(path, token),
          intentIds: request.intentIds,
          periodYm: request.period,
        }));
      }
      const missing = selected.filter(row => !row.preapproval_id).map(row => ({
        intentId: row.id, memberNumber: row.member_number, skipped: true,
        reason: "adhesion-incompleta", error: "Falta completar la adhesión en Mercado Pago.",
      }));
      const preapprovalIds = selected.map(row => row.preapproval_id).filter(Boolean);
      if (!preapprovalIds.length) return json(200, {
        ok: true, mode: "reconcile", count: missing.length, results: missing,
      });
      // El servicio interno vuelve a consultar MP. No acepta estados ni importes
      // aportados por el navegador y no emite nuevos cargos al proveedor.
      const response = await fetch(`${supabaseUrl}/functions/v1/mp-webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({
          repair: true, subscriptions: true, preapprovalIds,
          notifications: false, actorId: user.id,
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result || !Array.isArray(result.results)) {
        return json(502, { error: "No se pudo confirmar la conciliación. Consultá el estado antes de reintentar." });
      }
      return json(200, {
        ...result, mode: "reconcile", notifications: false,
        count: result.results.length + missing.length, results: [...result.results, ...missing],
      });
    }
    const kind = body?.kind === "reservation" ? "booking" : String(body?.kind || "dues");
    const withColonia = body?.chargeScope === MP_COLONIA_ACCOUNT_SCOPE;
    const withPool = body?.chargeScope === MP_POOL_ACCOUNT_SCOPE;
    const poolSeason = withPool || (kind === "pool" && !String(body?.guestName || "").trim());
    const tennisOnly = body?.chargeScope === MP_TENNIS_SCOPE || ((withColonia || withPool) &&
      Array.isArray(body?.chargeBreakdown?.items) && body.chargeBreakdown.items.every((item: {scope?:string}) => item?.scope === MP_TENNIS_SCOPE));
    if (body?.poolNumbers && !poolSeason) return json(400,{error:"Los beneficiarios corresponden al pase de temporada."});
    const requestingBreakdown = withColonia || withPool || tennisOnly || body?.chargeScope === MP_COMBINED_SCOPE;
    if (!["dues", "pool", "subscription", "booking", "reservation", "colonia"].includes(kind)) {
      return json(400, { error: "Tipo de cobro inválido." });
    }
    const amount = money(body?.amount);
    if (amount <= 0) return json(400, { error: "Importe inválido." });
    const requestedDiscount = Number(body?.discount ?? 0);
    if (!Number.isFinite(requestedDiscount) || requestedDiscount < 0) {
      return json(400, { error: "Importe de descuento inválido." });
    }
    const discount = money(requestedDiscount);
    const discountDetail = String(body?.discountDetail || "").replace(/\s+/g, " ").trim().slice(0, 180);
    if (discount > 0 && discountDetail.length < 3) {
      return json(400, { error: "Falta el detalle del descuento." });
    }
    const channel = channelOf(kind, body?.channel);
    if (kind === "colonia" && channel === "subscription") {
      return json(400, { error: "Colonia no se debita junto con la cuota social." });
    }

    const accountDesk = (withColonia || poolSeason) && channel === "onsite";
    if (requestingBreakdown && (kind !== "dues" || channel === "subscription")) {
      return json(400, { error: "El abono de tenis requiere un pago único." });
    }
    const admin = createClient(supabaseUrl, serviceKey);
    const { data: setting } = await admin.from("app_settings").select("value").eq("key", "mercadopago").maybeSingle();
    const mpSet = setting?.value && typeof setting.value === "object" ? setting.value as Record<string, unknown> : {};
    if (mpSet.enabled !== true) {
      return json(503, { error: "Mercado Pago todavía no está habilitado en Configuración." });
    }

    const { data: isStaff } = await userClient.rpc("has_staff_access");
    const wantedNumber = String(body?.memberNumber || "").trim();

    let concept = String(body?.concept || titleOf(kind)).slice(0, 240);
    if (kind === "colonia" && channel === "subscription") return json(400, { error: "Colonia admite pagos individuales por portal o QR." });
    const coloniaDesk = kind === "colonia" && channel === "onsite" && isStaff === true;
    let enrollmentId = String(body?.enrollmentId || "").trim();
    const enrollmentIds: string[] = [];
    if (withColonia) {
      const selected = body?.enrollmentIds ?? [enrollmentId];
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!Array.isArray(selected) || selected.length < 1 || selected.length > 4 ||
        selected.some(id => typeof id !== "string" || !uuid.test(id))) return json(400,{error:"Elegí de una a cuatro inscripciones válidas."});
      enrollmentIds.push(...selected.map(id => id.toLowerCase()).sort());
      if (new Set(enrollmentIds).size !== enrollmentIds.length || !enrollmentIds.includes(enrollmentId.toLowerCase()))
        return json(400,{error:"La selección de alumnos no coincide con la inscripción."});
      enrollmentId = enrollmentIds[0];
      if (accountDesk) {
        if (isStaff !== true || !wantedNumber) return json(403,{error:"Seleccioná al titular en Caja para emitir el QR."});
        const permission = await userClient.rpc("has_capability",{p_capability:"payments.collect"});
        if (permission.error || permission.data !== true) return json(403,{error:"Falta el permiso para cobrar la cuenta del titular."});
      }
    }
    const coloniaScope = String(body?.coloniaScope || "todo");
    if (enrollmentId && kind==="dues" && !withColonia) return json(400,{error:"La inscripción requiere un cobro de Colonia con su desglose."});
    const familyId = String(body?.coloniaFamilyId || "").trim();
    let familyTicket = "";
    let familyQuoteStale = false;
    let familyGuardianId: string | null = null;
    const releaseDraft = familyId && body?.releaseFamilyDraft === true;
    if (familyId && !coloniaDesk) return json(403, {error:"El QR familiar se emite desde Caja Colonia."});
    let coloniaQuote: Record<string, unknown> | null = null;
    async function coloniaDetails(payer: unknown) {
      return await userClient.rpc("colonia_checkout_details", {
        p_member_id: payer, p_enrollment_id: enrollmentId, p_scope: coloniaScope, p_amount: amount,
      });
    }
    // El identificador proviene de la consulta autorizada por inscripción o grupo.
    async function existingColoniaReceipt(id: string) {
      const {data, error} = await admin.from("mp_intents").select(receiptFields).eq("id",id).maybeSingle();
      if (error || !data || (data.status !== "approved" && !data.applied_at)) {
        return json(503,{error:"No se pudo confirmar el estado del pago anterior. Volvé a consultarlo."});
      }
      return receivedPayment(data, channel, !familyId || data.meta?.coloniaFamilyId !== familyId);
    }
    if (kind === "colonia" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(enrollmentId)) {
      return json(400, { error: "Falta la inscripción de Colonia." });
    }
    let member: Record<string, unknown> | null = null;
    if (preparedSubscription) {
      const target = await admin.from("members").select(memberSelect())
        .eq("id", preparedSubscription.memberId).maybeSingle();
      if (target.error || !target.data || String(target.data.member_number) !== wantedNumber
        || Number(target.data.outstanding_balance) !== preparedSubscription.amount) {
        return json(409, { error: "Cambió la ficha o la cuota seleccionada. Volvé a consultar la adhesión." });
      }
      member = target.data;
    } else if (coloniaDesk) {
      const { data, error } = familyId
        ? await userClient.rpc("colonia_family_checkout", {p_order:familyId, p_enrollment:enrollmentId, p_scope:coloniaScope, p_amount:amount})
        : await coloniaDetails(null);
      if (familyId && !error) {
        if (data?.existing) return await existingColoniaReceipt(data.existing);
        if (!data?.ticket) return json(409, {error:"No se pudo verificar la operación familiar."});
        familyTicket = data.ticket;
        familyQuoteStale = data.stale === true;
        familyGuardianId = data.guardianId || null;
      }
      if (error) return json(409, { error: error.message });
      if (data?.held) return await existingColoniaReceipt(data.held);
      coloniaQuote = data?.quote;
      if (data?.payer) {
        const result = await admin.from("members").select(memberSelect()).eq("id", data.payer).single();
        if (result.error || !result.data) return json(409, { error: "No se pudo verificar al responsable de la inscripción." });
        member = result.data;
      }
    } else if (wantedNumber && isStaff) {
      const { data } = await admin
        .from("members")
        .select(memberSelect())
        .eq("member_number", wantedNumber)
        .maybeSingle();
      member = data;
      if (withColonia && !member) return json(400,{error:"No se encontró al titular seleccionado."});
    }
    if (!member && !coloniaDesk) {
      const { data } = await admin
        .from("members")
        .select(memberSelect())
        .eq("profile_id", user.id)
        .maybeSingle();
      member = data;
    }
    if (!member && !coloniaDesk) {
      const { data: profile } = await admin.from("profiles").select("document_number, email").eq("id", user.id).maybeSingle();
      const dni = String(profile?.document_number || "").replace(/\D/g, "");
      if (dni) {
        const { data } = await admin
          .from("members")
          .select(memberSelect())
          .eq("document_number", dni)
          .maybeSingle();
        member = data;
      }
    }
    if (!member && !coloniaDesk) return json(400, { error: "No encontramos la ficha del socio." });
    if (member && !memberMayOperate(member)) {
      return json(400, { error: "El socio está inactivo y no puede generar un cobro." });
    }

    let poolQuote = null;
    let poolGuestQuote = null;
    let poolAccountProof = null;
    let poolNumbers: string[] = [];
    async function readPoolQuote() {
      return await admin.rpc(withPool ? "mp_pool_account_quote" : "mp_pool_checkout_quote",{
        p_member:member?.id,p_numbers:poolNumbers,...(withPool ? {p_items:body?.chargeBreakdown?.items} : {}),
      });
    }
    if (poolSeason) {
      if (!member || (wantedNumber && wantedNumber !== member.member_number) || channel === "subscription" ||
          (body?.guestName || enrollmentId || familyId)) return json(400,{error:"Revisá el titular y los conceptos del pase de pileta."});
      if (accountDesk) {
        const access = await userClient.rpc("has_capability",{p_capability:"pool.operate"});
        if (isStaff !== true || !wantedNumber || access.error || access.data !== true) return json(403,{error:"Falta el permiso de Caja de Pileta."});
        if (withPool) {
          const access = await userClient.rpc("has_capability",{p_capability:"payments.collect"});
          if (access.error || access.data !== true) return json(403,{error:"Falta el permiso para cobrar la cuenta del titular."});
        }
      } else if (isStaff && member.profile_id !== user.id) return json(403,{error:"Para un cobro de terceros usá Caja de Pileta."});
      const selected = body?.poolNumbers;
      if (!Array.isArray(selected) || !selected.length || selected.some(n => typeof n!=="string" || !/^\d+$/.test(n)) ||
          new Set(selected).size !== selected.length) return json(400,{error:"Elegí los beneficiarios de pileta sin repetir."});
      poolNumbers = [...selected].sort();
      const quote = await readPoolQuote();
      if (quote.error) return json(quote.error.code==="JC001" ? 409 : 503,{error:quote.error.message});
      poolQuote = withPool ? quote.data?.pool : quote.data;
      if (!poolQuote?.people?.length || poolQuote.payer !== member.id ||
          Number(poolQuote.amount) !== (withPool ? Number(body?.chargeBreakdown?.poolAmount) : amount))
        return json(409,{error:"Cambió el importe del derecho a pileta. Actualizá la selección."});
      if (withPool) poolAccountProof = quote.data;
      concept = "Derecho a pileta temporada · " + poolNumbers.join(", ");
    }
    // Validar antes de crear una intención o pedir un QR al proveedor. Los pagos
    // ya aprobados siguen su acreditación/conciliación existente en el webhook.
    if (kind === "pool" && !poolSeason) {
      const { data: poolSettings, error: poolSettingsError } = await admin
        .from("app_settings").select("value").eq("key", "pool").maybeSingle();
      if (poolSettingsError) return json(503, { error: "No se pudo verificar la tarifa de invitados." });
      try {
        poolGuestQuote = approvedPoolGuestCheckout(poolSettings?.value, {
          amount: body?.amount, guestName: body?.guestName, withPool: body?.withPool,
        });
      } catch (err) {
        return json(409, { error: err instanceof Error ? err.message : "Revisá el cobro del invitado." });
      }
      concept = "Invitado con pileta · " + poolGuestQuote.guestName;
    }

    if (withColonia && member && (accountDesk || (isStaff && member.profile_id !== user.id))) {
      const {data:authorized,error:accessError} = await userClient.rpc("mp_colonia_account_students",{
        p_member:member.id,p_enrollment:enrollmentId,p_scope:coloniaScope,p_desk:accountDesk,
      });
      if (accessError || !enrollmentIds.every(id => authorized?.students?.some((row:{id:string}) => row.id===id)))
        return json(403,{error:"La selección requiere permiso de cobro y un responsable autorizado para cada alumno."});
    }

    if (kind === "colonia") {
      if (!coloniaDesk) {
        const { data, error } = await coloniaDetails(member?.id);
        if (error) return json(409, { error: error.message });
        if (data?.held) return await existingColoniaReceipt(data.held);
        coloniaQuote = data?.quote;
      }
      if (!coloniaQuote || Number(coloniaQuote.amount) !== amount || !Array.isArray(coloniaQuote.items)) {
        return json(409, { error: "Cambió el saldo de Colonia. Actualizá la cuenta." });
      }
      concept = (familyId ? "Colonia de Verano · Familia · " : "Colonia de Verano · ") + (coloniaScope === "inscripcion" ? "Inscripción" : coloniaScope === "plan" ? "Plan" : "Inscripción y servicios");
    }
    if (discount > 0 && wantedNumber && wantedNumber !== String(member?.member_number)) {
      return json(400, { error: "No se encontró la ficha indicada para el descuento." });
    }
    let discountAuthorization;
    try {
      discountAuthorization = await authorizeMpCounterDiscount({
        discount, detail: discountDetail, kind, userId: user.id, memberId: member?.id,
        hasCapability: async (capability: string) => {
          const { data, error } = await userClient.rpc("has_capability", { p_capability: capability });
          if (error) throw new Error("No se pudo verificar el permiso de cobro.");
          return data === true;
        },
      });
    } catch (err) {
      return json(403, { error: err instanceof Error ? err.message : "Descuento sin autorización." });
    }

    if ((kind === "dues" && !tennisOnly) || kind === "subscription") {
      const { data: exempt } = await admin.rpc("member_id_is_dues_exempt", { mid: member?.id });
      if (exempt === true) {
        return json(400, { error: "Esta categoría no abona cuota social." });
      }
    }

    // Mail de la cuenta de Mercado Pago con la que el socio se adhiere.
    // Sin plan, Mercado Pago rechaza el alta si el que paga entra con otro mail.
    const requestedPayer = channel === "subscription" ? normalizePayerEmail(body?.payerEmail) : "";
    if (requestedPayer) {
      const problem = payerEmailProblem(requestedPayer);
      if (problem) return json(400, { error: problem, needsPayerEmail: true });
    }

    // Adhesión al débito: sin deuda de cuota y una sola abierta por socio.
    if (channel === "subscription" || kind === "subscription") {
      const outstanding = Number(member?.outstanding_balance) || 0;
      if (outstanding > 0.01 && !preparedSubscription) {
        return json(400, {
          error: "Para adherirte al débito tenés que estar al día. Primero regularizá la deuda.",
          outstanding,
        });
      }
      const { data: openSubs, error: openErr } = await admin
        .from("mp_intents")
        .select("id, status, amount, payer_email, init_point, sandbox_init_point, preapproval_id, created_at, meta")
        .eq("kind", "subscription")
        .eq("member_id", member?.id)
        .in("status", ["pending", "in_process", "authorized", "approved"])
        .order("created_at", { ascending: false })
        .limit(10);
      if (openErr) return json(500, { error: openErr.message || "No se pudo revisar la adhesión." });
      const active = (openSubs || []).find((row) => {
        const st = String(row.status || "").toLowerCase();
        return st === "authorized" || st === "approved";
      });
      if (active) {
        const drift = subscriptionAmountDrift(active.amount, amount);
        return json(409, {
          error: "Ya tenés el débito automático activo. Solo se puede adherir una vez.",
          id: active.id,
          status: active.status,
          already: true,
          ...(drift ? { amountDrift: drift } : {}),
        });
      }
      let pending = (openSubs || [])[0] || null;
      if (preparedSubscription && pending && pending.id !== preparedSubscription.sourceIntent) {
        // Repetir «Preparar enlace» recupera la adhesión que esa preparación
        // ya creó. Nunca cancela una adhesión más nueva por un doble clic.
        if ((openSubs || []).length !== 1
          || pending.meta?.preparation?.sourceIntent !== preparedSubscription.sourceIntent
          || normalizePayerEmail(pending.payer_email) !== requestedPayer
          || !pending.preapproval_id || !pending.init_point) {
          return json(409, { error: "Ya hay otra adhesión en preparación. Consultá su estado antes de continuar." });
        }
        const remote = await mpJson(`/preapproval/${encodeURIComponent(pending.preapproval_id)}`, token);
        if (!preapprovalOwnedByIntent(remote, { preapprovalId: pending.preapproval_id, intentId: pending.id })
          || String(remote.status).toLowerCase() !== "pending"
          || String(remote.auto_recurring?.currency_id || "").toUpperCase() !== "ARS"
          || Number(remote.auto_recurring?.transaction_amount) !== preparedSubscription.amount) {
          return json(409, { error: "La adhesión preparada cambió en Mercado Pago. Consultá su estado antes de continuar." });
        }
        body.restartAdhesion = false;
      }
      const restartReason = adhesionRestartReason(pending, {
        payerEmail: requestedPayer,
        restart: body?.restartAdhesion === true,
      });
      if (restartReason) {
        // Se dan de baja todas las adhesiones sin autorizar antes de abrir otra.
        for (const old of openSubs || []) {
          if (!["pending", "in_process"].includes(String(old.status || "").toLowerCase())) continue;
          if (old.preapproval_id) {
            try {
              await mpJson(`/preapproval/${old.preapproval_id}`, token, {
                method: "PUT",
                body: { status: "cancelled" },
                idempotencyKey: `cancel-${old.id}`,
              });
            } catch (err) {
              const remote = await mpJson(`/preapproval/${old.preapproval_id}`, token).catch(() => null);
              const closed = ["cancelled", "paused"].includes(String(remote?.status || "").toLowerCase());
              if (!closed) {
                return json(409, {
                  error: "Mercado Pago no dio de baja la adhesión anterior. Probá de nuevo en unos minutos.",
                  detail: err instanceof Error ? err.message : undefined,
                  id: old.id,
                });
              }
            }
          }
          // Sin pasar por apply_mp_subscription: la ficha del socio no registra
          // una adhesión que nunca se autorizó, y así no queda atada al
          // preapproval viejo cuando se autorice el nuevo.
          const { error: closeErr } = await admin.from("mp_intents").update({
            status: old.preapproval_id ? "cancelled" : "rejected",
            updated_at: new Date().toISOString(),
            meta: {
              ...((old.meta || {}) as Record<string, unknown>),
              cancelledReason: `adhesion_${restartReason}`,
              cancelledAt: new Date().toISOString(),
            },
          }).eq("id", old.id).in("status", ["pending", "in_process"]);
          if (closeErr) return json(500, { error: closeErr.message || "No se pudo cerrar la adhesión anterior." });
        }
        pending = null;
      }
      if (pending) {
        const initPoint = String(pending.init_point || pending.sandbox_init_point || "");
        const drift = subscriptionAmountDrift(pending.amount, amount);
        if (initPoint) {
          if (drift && !pending.preapproval_id) {
            return json(409, {
              error: "La adhesión pendiente quedó con la tarifa anterior y Mercado Pago no tiene un débito para actualizar.",
              id: pending.id,
              status: pending.status,
              already: true,
              amountDrift: drift,
            });
          }
          if (drift) {
            if (!subscriptionTariffMayUpdate(pending.status)) {
              return json(409, {
                error: "La adhesión ya autorizada no cambia de tarifa sola.",
                id: pending.id,
                status: pending.status,
                already: true,
                amountDrift: drift,
              });
            }
            const billingDay = subscriptionBillingDay(member);
            let remote;
            try {
              remote = await mpJson(`/preapproval/${pending.preapproval_id}`, token);
            } catch {
              return json(409, {
                error: "Mercado Pago no confirmó de quién es esta adhesión.",
                id: pending.id,
                amountDrift: drift,
              });
            }
            if (!preapprovalOwnedByIntent(remote, { preapprovalId: pending.preapproval_id, intentId: pending.id })) {
              return json(409, {
                error: "La preaprobación no pertenece a esta adhesión.",
                id: pending.id,
                amountDrift: drift,
              });
            }
            let updated;
            try {
              updated = await mpJson(`/preapproval/${pending.preapproval_id}`, token, {
                method: "PUT",
                body: preapprovalAmountUpdate(amount, billingDay),
              });
            } catch {
              return json(409, {
                error: "Mercado Pago rechazó el cambio de tarifa.",
                id: pending.id,
                amountDrift: drift,
              });
            }
            const confirmed = confirmedPreapprovalAmount(updated, {
              preapprovalId: pending.preapproval_id,
              intentId: pending.id,
              amount,
              billingDay,
            });
            if (!confirmed.ok) {
              return json(409, {
                error: "Mercado Pago no confirmó el capital nuevo. La adhesión queda con la tarifa anterior.",
                id: pending.id,
                reason: confirmed.reason,
                amountDrift: drift,
              });
            }
            const { error: amountErr } = await admin
              .from("mp_intents")
              .update({ amount: confirmed.amount, updated_at: new Date().toISOString() })
              .eq("id", pending.id);
            if (amountErr) return json(500, { error: amountErr.message || "No se pudo guardar la tarifa nueva." });
          }
          return json(200, {
            id: pending.id,
            kind: "subscription",
            channel: "subscription",
            status: pending.status,
            initPoint,
            qrData: null,
            amount: drift ? amount : (money(pending.amount) || amount),
            already: true,
            reused: true,
            payerEmail: pending.payer_email || null,
            ...(drift ? { amountUpdated: true, amountDrift: drift } : {}),
          });
        }
        return json(409, {
          error: "Ya hay una adhesión en curso. Esperá la confirmación de Mercado Pago o terminá esa adhesión.",
          id: pending.id,
          status: pending.status,
          already: true,
        });
      }
    }

    const origin = kind === "pool" ? originOf(body?.origin, site) : accountOrigin(originOf(body?.origin, site));
    const backPath = kind === "pool" && channel === "onsite"
      ? "/entrada-pileta"
      : kind === "colonia"
        ? "/cuenta/colonia"
      : (kind === "booking" || kind === "reservation")
        ? "/reservas"
        : "/cuenta";
    const success = `${origin}${backPath}?mp=ok`;
    const failure = `${origin}${backPath}?mp=fail`;
    const pending = `${origin}${backPath}?mp=pending`;
    const notify = `${supabaseUrl}/functions/v1/mp-webhook`;
    const { data: profile } = await admin.from("profiles").select("document_number, email").eq("id", user.id).maybeSingle();
    const email = channel === "subscription" && requestedPayer
      ? requestedPayer
      : (coloniaDesk || accountDesk) ? firstDeliverableEmail(member?.email) : firstDeliverableEmail(member?.email, profile?.email, user.email);
    if (channel === "subscription") {
      // Antes de abrir el cobro: un mail que Mercado Pago no va a aceptar deja
      // una adhesión que el socio nunca puede terminar.
      const problem = payerEmailProblem(email);
      if (problem) return json(400, { error: problem, needsPayerEmail: true, suggestedEmail: email || null });
    }
    const dni = dniOf(member?.document_number) || ((coloniaDesk || accountDesk) ? "" : dniOf(profile?.document_number));

    // El socio paga una sola vez: el servicio coteja cada concepto contra el
    // auxiliar vigente antes de crear el intent. Nunca se confía en el browser.
    let combinedQuote: ReturnType<typeof normalizeMpCombinedCharge> | null = null;
    let tennisLedgerQuote = null;
    let accountColoniaProof = null;
    if (kind === "dues") {
      const { data: held, error } = await admin.from("mp_intents")
        .select("id, amount, provider_payment_id, breakdown:meta->chargeBreakdown, recovery:meta->socialRecoveryConflict")
        .eq("member_id", member?.id).eq("kind", "dues").eq("status", "approved")
        .is("applied_at", null).eq("meta->>reconciliationState", "pending");
      if (error) return json(503, { error: "No se pudo verificar si ya hay un pago en conciliación." });
      const items = requestingBreakdown ? body?.chargeBreakdown?.items : duesScheduleOf(body?.schedule)?.map(
        (row) => ({ scope: "cuota_social", dueOn: row.dueOn }),
      );
      const wantsSocial = requestingBreakdown
        ? Array.isArray(items) && items.some((item: {scope?: string}) => item.scope === "cuota_social")
        : true;
      const existing = (held || []).find((row) => overlapsMpReconciliation(row.breakdown?.items, items)
        || (wantsSocial && row.recovery === true));
      if (existing) return json(200, {
        id: existing.id, kind, status: "approved", amount: existing.amount,
        providerPaymentId: existing.provider_payment_id, reconciliationPending: true, relatedPayment: true,
      });
    }
    if (requestingBreakdown) {
      try {
        if (withColonia) {
          if (!enrollmentId || !member?.id) return json(400,{error:"Elegí una inscripción de Colonia."});
          const {data:account,error} = await userClient.rpc("colonia_checkout_details",{
            p_member_id:member.id,p_enrollment_id:enrollmentId,p_scope:coloniaScope,
          });
          if (error || account?.payer !== member.id) return json(403,{error:"No se pudo verificar al responsable de la inscripción."});
          if (account?.held) return json(409,{error:"Hay un pago aprobado de Colonia en conciliación."});
          if (!account?.quote?.amount) return json(409,{error:"La inscripción ya no tiene saldo disponible."});
          const groupQuote = enrollmentIds.length > 1 || accountDesk;
          const snapshot = await admin.rpc(groupQuote ? "mp_cuenta_colonia_group_quote" : "mp_cuenta_colonia_quote",{
            p_member:member.id,...(groupQuote ? {p_enrollments:enrollmentIds} : {p_enrollment:enrollmentId}),
            p_scope:coloniaScope,p_items:body.chargeBreakdown.items,p_day:account.quote.date,
          });
          if (snapshot.error || !snapshot.data || Number(snapshot.data.colonia?.amount)!==Number(body?.chargeBreakdown?.coloniaAmount))
            return json(409,{error:snapshot.error?.message || "El cobro conjunto de Colonia aún no está disponible."});
          accountColoniaProof=snapshot.data;
        }
        const quote = normalizeMpCombinedCharge(body?.chargeBreakdown, {
          amount, discount, creditApplied: body?.creditApplied ?? 0, chargeScope: body.chargeScope,
        });
        if (tennisOnly) {
          const { data, error } = await admin.rpc("mp_tennis_checkout_quote", {
            p_member_id: member?.id, p_items: quote.items,
          });
          if (error || !data?.months) {
            return json(error?.code === "JC001" ? 409 : 503, {
              error: error?.code === "JC001" ? error.message : "No se pudo verificar el abono de tenis.",
            });
          }
          tennisLedgerQuote = data;
          const firstMonth = quote.items[0].dueOn.slice(0, 7);
          const lastMonth = quote.items[quote.items.length - 1].dueOn.slice(0, 7);
          concept = quote.items.length === 1 ? "Abono tenis · " + firstMonth
            : `Abono tenis · ${quote.items.length} meses (${firstMonth} a ${lastMonth})`;
        } else {
          const { data: lines, error: ledgerError } = await admin.from("fee_ledger_lines")
            .select("line_date,type_label,pending")
            .eq("member_number", String(member?.member_number))
            .gt("pending", 0)
            .limit(1000);
          if (ledgerError) return json(500, { error: "No se pudo revisar la deuda de Connect." });
          assertMpCombinedAgainstLedger(quote, lines || []);
        }
        if (quote.creditApplied > 0.009) {
          // Crédito social aplicado al liquidar cuotas: la ficha puede estar
          // positiva aunque el capital abierto sea mayor (crédito ya registrado).
          // Usar la misma comprobación que hace el RPC al acreditar, no sólo
          // outstanding_balance negativo.
          const { data: periods, error: periodsError } = await admin
            .from("member_dues_periods").select("capital_open")
            .eq("member_id", member?.id).gt("capital_open", 0).limit(1000);
          if (periodsError) return json(500, { error: "No se pudo verificar el crédito de Connect." });
          const open = (periods || []).reduce((sum: number, row: { capital_open?: number }) =>
            sum + Math.max(0, Number(row.capital_open) || 0), 0);
          const available = Math.max(0, Math.round(
            (open - Math.max(0, Number(member?.outstanding_balance) || 0)) * 100
          ) / 100);
          if (quote.creditApplied > available + 0.01) {
            return json(400, { error: "El saldo a favor social ya no alcanza para el cobro." });
          }
        }
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/Argentina/Buenos_Aires",
          year: "numeric", month: "2-digit", day: "2-digit",
        }).format(new Date());
        for (const item of quote.items) {
          if (item.scope !== "cuota_social") continue;
          const { data: surcharge, error: surchargeError } = await admin.rpc(
            "cobro_period_surcharge_open",
            {
              p_member_id: member?.id,
              p_due: item.dueOn,
              p_late_base: item.capital,
              p_capital_open: item.capital,
              p_today: today,
            },
          );
          if (surchargeError) return json(500, { error: "No se pudo validar la mora social." });
          if (Math.abs(Math.round((Number(surcharge) || 0) * 100)
            - Math.round(item.surcharge * 100)) > 1) {
            return json(400, { error: "El importe de mora social cambió. Volvé a cargar el cobro." });
          }
        }
        // Evitar cobrar dinero externo si el RPC aún no puede distribuirlo.
        // El gate se habilita sólo cuando función, trigger y cuenta están listos.
        const { data: ready, error: readyError } = await admin.rpc("mp_combined_reconciliation_ready");
        if (readyError || ready !== true) {
          return json(503, {
            error: "El cobro conjunto todavía no tiene instalada la conciliación contable. No se generó ningún QR.",
          });
        }
        if (withColonia) {
          concept = ["Colonia de Verano",quote.socialAmount > 0 ? "Cuota social" : "",quote.tennisAmount > 0 ? "Abono tenis" : ""].filter(Boolean).join(" · ");
        }
        if (withPool) concept = ["Derecho a pileta temporada",quote.socialAmount ? "Cuota social" : "",quote.tennisAmount ? "Abono tenis" : ""].filter(Boolean).join(" · ");
        combinedQuote = quote;
      } catch (err) {
        return json(400, { error: err instanceof Error ? err.message : "Desglose del cobro inválido." });
      }
    }
    if ((kind === "dues" || kind === "subscription")
       && isTennisCharge(concept, body?.chargeScope) && !combinedQuote) {
      return json(400, { error: "El pago necesita el desglose de cuota social y tenis." });
    }
    // Sólo valida nuevos cobros sociales; los servicios independientes y pagos aprobados no cambian.
    if (member?.id && (kind === "dues" || kind === "subscription") &&
        (!combinedQuote || Number(combinedQuote.socialAmount) > 0.009)) {
      const items = combinedQuote ? combinedQuote.items.filter(item => item.scope === "cuota_social")
        : (duesScheduleOf(body?.schedule) || []).map(row => ({ scope: "cuota_social", dueOn: row.dueOn }));
      const { error } = await admin.rpc("assert_social_recovery_checkout", {
        p_member_id: member.id, p_items: items, p_subscription: kind === "subscription",
      });
      if (error) return json(error.code === "P0001" ? 409 : 503, { error: error.message || "No se pudo verificar el período social." });
    }
    const guestName = poolGuestQuote?.guestName || String(body?.guestName || "").trim().slice(0, 80);
    const booking = body?.booking && typeof body.booking === "object"
      ? (body.booking as Record<string, unknown>)
      : null;
    let balanceQuote = null;
    let depositQuote = null;
    if (booking && ("settleBalance" in booking || "reservationId" in booking)) {
      if (kind !== "booking" || channel !== "online" || booking.settleBalance !== true ||
          typeof booking.reservationId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(booking.reservationId)) {
        return json(400, {error:"Seleccioná la reserva original para pagar su saldo."});
      }
      if (!member || (wantedNumber && wantedNumber !== member.member_number) || (isStaff && member.profile_id !== user.id)) {
        return json(403, {error:"Seleccioná una reserva de tu propia cuenta."});
      }
      const {data, error} = await admin.rpc("mp_reservation_balance_quote", {p_member:member.id, p_reservation:booking.reservationId});
      if (error || !data || Number(data.amount) !== amount) return json(409, {error:error?.message || "Cambió el saldo de la reserva. Actualizá la ficha."});
      balanceQuote = data;
      concept = ("Resto reserva · " + data.facilityId + " · " + data.date + " " + data.time).slice(0,240);
    }
    if (kind === "booking" && channel === "subscription") return json(400, {error:"La reserva requiere un pago único."});
    if (kind === "booking" && !balanceQuote) {
      const desk = channel === "onsite";
      if (!booking || /^resto\s+(de\s+)?reserva/i.test(concept) || typeof booking.facilityId !== "string" ||
          !booking.facilityId.trim() || typeof booking.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(booking.date) ||
          typeof booking.time !== "string" || !booking.time.trim()) {
        return json(400, {error:"Verificá el turno antes de pagar la reserva."});
      }
      if (!member || (wantedNumber && wantedNumber !== member.member_number) ||
          (!desk && isStaff && member.profile_id !== user.id)) {
        return json(403, {error:"Seleccioná al titular de la reserva."});
      }
      if (desk) {
        if (!isStaff || !wantedNumber) return json(403,{error:"Seleccioná al titular en Caja."});
        const access = await userClient.rpc("has_capability",{p_capability:"payments.collect"});
        if (access.error || access.data !== true) return json(403,{error:"Falta el permiso para cobrar en Caja."});
      }
      const {data, error} = await admin.rpc("mp_reservation_deposit_quote", {
        p_member:member.id, p_facility:booking.facilityId, p_day:booking.date, p_time:booking.time,
      });
      const payFull = desk && booking.payFull === true;
      if (error || !data || Number(payFull ? data.estimatedPrice : data.depositAmount) !== amount ||
          Number(data.estimatedPrice) !== Number(booking.estimatedPrice) ||
          Number(data.depositAmount) !== Number(booking.depositAmount) ||
          (booking.endTime && booking.endTime !== data.endTime)) {
        return json(409, {error:error?.message || "Cambió la tarifa o el turno. Actualizá la reserva."});
      }
      depositQuote = desk ? {...data, payFull, status:"confirmed", notes:String(booking.notes || "").slice(0,500)} : data;
    }
    const bookingMeta = balanceQuote ?? (booking && (kind === "booking" || kind === "reservation")
      ? {
        facilityId: String(booking.facilityId || "").slice(0, 80) || undefined,
        facilityName: String(booking.facilityName || "").slice(0, 120) || undefined,
        date: String(booking.date || "").slice(0, 10) || undefined,
        time: String(booking.time || "").slice(0, 16) || undefined,
        endTime: String(booking.endTime || "").slice(0, 16) || undefined,
        guests: Number(booking.guests) || 0,
        guestNames: String(booking.guestNames || "").slice(0, 500) || undefined,
        estimatedPrice: Number(booking.estimatedPrice) || undefined,
        depositAmount: Number(booking.depositAmount) || undefined,
        status: String(booking.status || "confirmed").slice(0, 32) || "confirmed",
        ...depositQuote,
      }
      : null);
    const rawPos = String(mpSet.posId || "jcsjcaja").trim().slice(0, 40) || "jcsjcaja";
    const posId = rawPos.replace(/[^a-zA-Z0-9]/g, "") || "jcsjcaja";

    const intentFields = {
        kind,
        status: "pending",
        member_id: member?.id ?? null,
        member_number: member?.member_number ?? null,
        amount,
        concept,
        payer_email: email || null,
        back_url: success,
        created_by: user.id,
        external_reference: familyTicket || crypto.randomUUID(),
        meta: {
          guestName: guestName || undefined,
          ...(poolGuestQuote ? { poolGuestQuote, withPool: true } : {}),
          ...(poolQuote ? {poolNumbers,poolQuote,...(poolAccountProof ? {poolAccountProof} : {})} : {}),
          channel,
          ...(discount > 0 && (kind === "dues" || kind === "subscription")
            ? { discount, discountDetail, discountAuthorization }
            : {}),
          ...(kind === "dues" ? { schedule: duesScheduleOf(body?.schedule) } : {}),
          ...(combinedQuote ? {
            chargeScope: combinedQuote.chargeScope,
            ...(tennisOnly ? { tennisLedgerQuote } : {}),
            ...(withColonia ? {accountColoniaProof,enrollmentId,...(enrollmentIds.length>1 ? {enrollmentIds} : {}),coloniaAmount:combinedQuote.coloniaAmount} : {}),
            chargeBreakdown: combinedQuote,
            combinedQuoteValidated: true,
            socialAmount: combinedQuote.socialAmount,
            socialCapital: combinedQuote.socialCapital,
            socialSurcharge: combinedQuote.socialSurcharge,
            tennisAmount: combinedQuote.tennisAmount,
            creditApplied: combinedQuote.creditApplied,
          } : {}),
          ...(bookingMeta ? { booking: bookingMeta } : {}),
          ...((kind === "dues" || kind === "subscription") && !combinedQuote ? { chargeScope: "cuota_social" } : {}),
          ...(kind === "colonia" && coloniaQuote ? {
            enrollmentId,
            ...(familyId ? {coloniaFamilyId:familyId, coloniaFamilyGuardianId:familyGuardianId} : {}),
            coloniaQuote,
            chargeScope: "colonia",
          } : {}),
          ...(kind === "subscription" ? { billingDay: subscriptionBillingDay(member) } : {}),
          ...(preparedSubscription ? { preparation: preparedSubscription } : {}),
        },
      };
    const accountKey = withColonia ? await accountIntentId([
      MP_COLONIA_ACCOUNT_SCOPE,member?.id,enrollmentId,accountColoniaProof,combinedQuote,discountAuthorization || null,...(accountDesk ? ["onsite"] : []),
    ]) : poolSeason ? await accountIntentId(["pileta_temporada",kind,member?.id,poolQuote,poolAccountProof,combinedQuote,discountAuthorization || null,channel]) : "";
    let accountTicket = balanceQuote ? await accountIntentId(["saldo_reserva", member?.id, balanceQuote]) : accountKey;
    if (depositQuote && booking?.requestId) {
      if (typeof booking.requestId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(booking.requestId)) {
        return json(400,{error:"Volvé a seleccionar el turno."});
      }
      accountTicket = await accountIntentId(["reserva",member?.id,channel,amount,bookingMeta,booking.requestId]);
    }
    if (accountDesk) {
      const {data,error} = await admin.rpc("mp_colonia_desk_ticket",{p_key:accountKey});
      if (error || !data) return json(503,{error:"No se pudo recuperar la operación de Caja."});
      accountTicket = data;
    }
    async function getOrCreateIntent(ticket: string) {
      const inserted = await admin.from("mp_intents").insert({
        ...intentFields, ...(ticket ? {id:ticket, external_reference:ticket} : {}),
      }).select("*").single();
      if (!ticket || inserted.error?.code !== "23505") return inserted;
      if (poolSeason || balanceQuote || depositQuote) return await admin.from("mp_intents").select("*").eq("id",ticket).eq("member_id",member?.id).eq("kind",kind).single();
      if (withColonia) return await admin.from("mp_intents").select("*").eq("id",ticket)
        .eq("member_id",member?.id).eq("meta->>chargeScope",MP_COLONIA_ACCOUNT_SCOPE).single();
      return await admin.from("mp_intents").select("*").eq("id",ticket).eq("kind","colonia")
        .eq("meta->>coloniaFamilyId",familyId).single();
    }
    const staleMessage = "Cambió el saldo familiar. Liberá la selección cuando venza el QR y volvé a elegir los alumnos.";
    async function deskQrResponse(intentId: string, orderId: string, showQr: boolean, failure?: {status: number; message: string}) {
      if (poolSeason && showQr && !failure) {
        const current = await readPoolQuote();
        if (current.error || JSON.stringify(current.data) !== JSON.stringify(withPool ? poolAccountProof : poolQuote)) {
          failure = {
            status: current.error && current.error.code !== "JC001" ? 503 : 409,
            message: current.error?.message || "Cambió el pase o la cuenta del titular. Actualizá la selección.",
          };
        }
      }
      const {data: stored, error} = await admin.from("mp_intents")
        .select("id,kind,amount,status,applied_at,provider_payment_id,meta,preference_id").eq("id",intentId).single();
      if (error || !stored) return json(503,{error:"No se pudo verificar el estado del cobro. Volvé a consultar."});
      if (stored.applied_at || stored.status === "approved") return receivedPayment(stored,channel);
      if (failure) return json(failure.status,{error:failure.message});
      if (stored.preference_id !== orderId || !["pending","in_process","authorized"].includes(stored.status)) {
        return json(409,{error:"La orden cambió. Volvé a consultar el cobro."});
      }
      if (familyQuoteStale && showQr) return json(409,{error:staleMessage});
      const qrData = showQr && stored.status === "pending" ? stored.meta?.qr_data || null : null;
      return json(200,{id:stored.id,kind:stored.kind,channel,amount:stored.amount,status:stored.status,
        qrData,initPoint:null,awaitingConfirmation:!qrData});
    }
    if (releaseDraft) {
      const released = await userClient.rpc("colonia_release_family_draft",{p_order:familyId});
      if (!released.error) return json(200,{released:true});
    }
    let { data: intent, error: intentErr } = familyQuoteStale || releaseDraft
      ? await admin.from("mp_intents").select("*").eq("id",familyTicket).eq("meta->>coloniaFamilyId",familyId).maybeSingle()
      : await getOrCreateIntent(familyTicket || accountTicket);
    if ((familyQuoteStale || releaseDraft) && !intent?.preference_id) {
      return json(409,{error:intent ? "La emisión del QR requiere verificación en Mercado Pago." : staleMessage});
    }
    if (accountTicket && intent && !intentErr) {
      if (intent.applied_at || intent.status==="approved") return receivedPayment(intent,channel);
      if (intent.init_point) return json(200,{kind,channel,amount,id:intent.id,status:"pending",initPoint:intent.init_point,qrData:null});
    }
    if ((familyTicket || accountDesk) && intent?.preference_id && !intentErr) {
      if (intent.applied_at || intent.status === "approved") {
        return receivedPayment(intent,channel);
      }
      const previous = await mpJson("/v1/orders/"+encodeURIComponent(intent.preference_id),token);
      if (String(previous.external_reference) !== String(intent.id)) return json(409,{error:"La orden QR no corresponde al cobro familiar."});
      if (["expired","canceled"].includes(String(previous.status))) {
        const rotated = accountDesk
          ? await admin.rpc("mp_colonia_desk_ticket",{p_key:accountKey,p_previous:accountTicket,p_provider_order:intent.preference_id})
          : await admin.rpc("colonia_rotate_family_qr",{p_order:familyId,p_ticket:familyTicket,p_provider_order:intent.preference_id});
        if (rotated.error || !rotated.data) return await deskQrResponse(intent.id,intent.preference_id,false,{status:409,message:"La orden familiar cambió. Volvé a consultar."});
        if (releaseDraft) {
          const released = await userClient.rpc("colonia_release_family_draft",{p_order:familyId});
          return released.error ? json(409,{error:released.error.message}) : json(200,{released:true});
        }
        if (familyQuoteStale) return json(409,{error:staleMessage});
        if (accountDesk) accountTicket = rotated.data;
        else familyTicket = rotated.data;
        ({data:intent,error:intentErr} = await getOrCreateIntent(rotated.data));
      } else {
        return await deskQrResponse(intent.id,intent.preference_id,previous.status === "created",
          releaseDraft ? {status:409,message:"Mercado Pago todavía tiene una orden activa o en procesamiento."} : undefined);
      }
    }
    if (intentErr || !intent) return json(500, { error: intentErr?.message || "No se pudo abrir el cobro." });

    if (channel === "subscription") {
      if (!email) {
        return json(400, { error: "Para el débito mensual hace falta un mail real del socio." });
      }
      let created: Record<string, unknown>;
      try {
        created = await mpJson("/preapproval", token, {
        method: "POST",
        idempotencyKey: `adhesion-${intent.id}`,
        body: {
          reason: concept,
          external_reference: intent.id,
          payer_email: email,
          auto_recurring: {
            frequency: 1,
            frequency_type: "months",
            transaction_amount: amount,
            currency_id: "ARS",
            billing_day: subscriptionBillingDay(member),
            billing_day_proportional: false,
          },
          back_url: `${accountOrigin(origin)}/cuenta?mp=sub`,
          status: "pending",
          notification_url: notify,
        },
        });
      } catch (err) {
        created = { error: err instanceof Error ? err.message : "Mercado Pago rechazó la adhesión." };
      }
      const initPoint = String(created.init_point || created.sandbox_init_point || "");
      if (!created.id || !initPoint) {
        // Sin enlace, la adhesión no se puede completar: se cierra y se guarda
        // el motivo, así el socio puede volver a intentar.
        const reason = String(created.error || "Mercado Pago no devolvió el enlace de adhesión.");
        await admin.from("mp_intents").update({
          status: "rejected",
          updated_at: new Date().toISOString(),
          meta: { ...((intent.meta || {}) as Record<string, unknown>), adhesionError: reason.slice(0, 300) },
        }).eq("id", intent.id);
        console.error(`Adhesión ${intent.id}: Mercado Pago no la creó: ${reason}`);
        return json(502, { error: `Mercado Pago no creó la adhesión: ${reason}`, payerEmail: email });
      }
      const { error: saveSubscriptionError } = await admin.from("mp_intents").update({
        preapproval_id: String(created.id),
        init_point: initPoint,
        sandbox_init_point: created.sandbox_init_point ? String(created.sandbox_init_point) : null,
        updated_at: new Date().toISOString(),
      }).eq("id", intent.id);
      if (saveSubscriptionError) return json(503, {
        error: "Mercado Pago preparó la adhesión, pero Connect no pudo guardar el enlace. Consultá su estado antes de reintentar.",
      });
      return json(200, { id: intent.id, kind, channel, status: "pending", initPoint, qrData: null, amount, payerEmail: email });
    }

    if (channel === "onsite") {
      await ensureCashRegister(token, posId);
      const created = await mpJson("/v1/orders", token, {
        method: "POST",
        ...((familyTicket || accountDesk || depositQuote) ? {idempotencyKey:intent.id} : {}),
        body: {
          type: "qr",
          total_amount: moneyText(amount),
          description: concept,
          external_reference: intent.id,
          expiration_time: "PT20M",
          config: { qr: { external_pos_id: posId, mode: "dynamic" } },
          transactions: { payments: [{ amount: moneyText(amount) }] },
          items: [{
            title: concept,
            unit_price: moneyText(amount),
            quantity: 1,
            unit_measure: "unit",
          }],
        },
      });
      const typeResponse = created.type_response as { qr_data?: string } | undefined;
      const qrData = String(typeResponse?.qr_data || "");
      if (!qrData) {
        const message = "Mercado Pago no devolvió el QR de mostrador.";
        if (familyTicket || accountDesk) return await deskQrResponse(intent.id,String(created.id || ""),false,{status:502,message});
        return json(502,{error:message});
      }
      if (familyTicket || accountDesk) {
        const {error} = await admin.rpc("colonia_store_family_qr",{p_intent:intent.id,p_provider_order:String(created.id || ""),p_qr:qrData});
        return await deskQrResponse(intent.id,String(created.id || ""),true,
          error ? {status:503,message:"No se pudo guardar el QR. Reintentá la misma operación."} : undefined);
      } else {
        await admin.from("mp_intents").update({
          preference_id: created.id ? String(created.id) : null,
          updated_at: new Date().toISOString(),
          meta: { ...(intent.meta || {}), channel, qr_data: qrData || undefined, order_id: created.id },
        }).eq("id", intent.id).is("applied_at", null).neq("status", "approved");
      }
      if (familyQuoteStale) return json(409,{error:staleMessage});
      return json(200, { id: intent.id, kind, channel, status: "pending", initPoint: null, qrData, amount });
    }

    const created = await mpJson("/checkout/preferences", token, {
      method: "POST",
      ...(accountTicket ? {idempotencyKey:accountTicket} : {}),
      body: {
        items: [{
          title: concept,
          quantity: 1,
          unit_price: amount,
          currency_id: "ARS",
        }],
        external_reference: intent.id,
        notification_url: notify,
        statement_descriptor: "JOCKEY CLUB SJ",
        binary_mode: true,
        metadata: { kind, member_number: member?.member_number, channel },
        payment_methods: { installments: 1, default_installments: 1 },
        back_urls: { success, failure, pending },
        ...(email ? {
          payer: {
            email,
            ...(dni ? { identification: { type: "DNI", number: dni } } : {}),
          },
        } : {}),
        ...(origin.startsWith("https://") ? { auto_return: "approved" } : {}),
      },
    });
    const initPoint = String(created.init_point || created.sandbox_init_point || "");
    if (!initPoint) return json(502, { error: "Mercado Pago no devolvió el enlace de pago." });
    const save = admin.from("mp_intents").update({
      preference_id: created.id ? String(created.id) : null,
      init_point: initPoint,
      sandbox_init_point: created.sandbox_init_point ? String(created.sandbox_init_point) : null,
      updated_at: new Date().toISOString(),
    }).eq("id", intent.id);
    if (accountTicket) {
      const {error} = await save.is("preference_id",null);
      if (error) return json(503,{error:"No se pudo guardar el enlace del pago conjunto."});
      const {data:stored} = await admin.from("mp_intents").select(receiptFields+",init_point").eq("id",intent.id).single();
      if (stored && (stored.applied_at || stored.status==="approved")) return receivedPayment(stored,channel);
      if (!stored?.init_point) return json(503,{error:"Reintentá para recuperar el enlace del pago conjunto."});
      return json(200,{id:intent.id,kind,channel,amount,status:stored.status,initPoint:stored.init_point,qrData:null});
    }
    await save;

    return json(200, { id: intent.id, kind, channel, status: "pending", initPoint, qrData: null, amount });
  } catch (err) {
    return json(500, { error: err instanceof Error ? err.message : "No se pudo abrir Mercado Pago." });
  }
});
