import { createClient } from "npm:@supabase/supabase-js@2";
import { DESK_RULES, deskBook, deskRule } from "./deskBrain.js";
import { searchArchive } from "./driveArchive.ts";

type StaffClient = ReturnType<typeof createClient>;

const MODELS = ["gemini-3.8-flash", "gemini-4-hydrogen", "gemini-2.5-flash"];

const TOOLS = [{
  functionDeclarations: [
    {
      name: "reglas",
      description: "Regla oficial del club. Usala antes de explicar cuota, mora, adelanto, exentos, reserva, grupo, comprobante, colonia, pileta o roles. No inventes una regla que no esté acá.",
      parameters: {
        type: "object",
        properties: {
          tema: {
            type: "string",
            enum: ["cuota", "mora", "adelanto", "exentos", "reserva", "grupo", "comprobante", "colonia", "pileta", "roles"],
          },
        },
        required: ["tema"],
      },
    },
    {
      name: "buscar_socio",
      description: "Busca en el padrón por número o por nombre. Devuelve hasta 5 fichas, sin saldos. Si hay una sola, seguí con ficha.",
      parameters: {
        type: "object",
        properties: { consulta: { type: "string" } },
        required: ["consulta"],
      },
    },
    {
      name: "ficha",
      description: "Lee una ficha real: categoría, saldo, próximo vencimiento, últimos cobros y cuotas abiertas. El número es el del padrón.",
      parameters: {
        type: "object",
        properties: { numero: { type: "string" } },
        required: ["numero"],
      },
    },
    {
      name: "grupo",
      description: "Grupo familiar de ese número: titular, integrantes, saldo de cada ficha y si está de baja. La deuda de hoy es el saldo. Si el vínculo, la deuda o la baja no cierran, seguí con archivo.",
      parameters: {
        type: "object",
        properties: { numero: { type: "string" } },
        required: ["numero"],
      },
    },
    {
      name: "comprobante",
      description: "Busca un cobro por el número de recibo, por ejemplo RC-111591-20261127.",
      parameters: {
        type: "object",
        properties: { recibo: { type: "string" } },
        required: ["recibo"],
      },
    },
    {
      name: "reservas",
      description: "Reservas de un día (YYYY-MM-DD) en la base de hoy. Si no pasás fecha, es hoy en San Juan. Para turnos anteriores al 3 de noviembre de 2026, usá archivo.",
      parameters: {
        type: "object",
        properties: { fecha: { type: "string" } },
      },
    },
    {
      name: "vivo",
      description: "Lee lo que está pasando ahora en la app. No es el archivo de LILA. Temas: panorama, resumen_dia, resumen_mes, porteria, pileta, colonia, cobros, caja, mercadopago, debitos, tenis, mensajes, reclamos, ingresos, solicitudes, pases, concesiones, novedades. resumen_dia y resumen_mes devuelven totales del club, no la lista de socios. Si hay un número de socio, pasalo en consulta. No inventes filas: si vuelve vacío, ese tema no tiene movimientos.",
      parameters: {
        type: "object",
        properties: {
          tema: {
            type: "string",
            enum: [
              "panorama",
              "resumen_dia",
              "resumen_mes",
              "porteria",
              "pileta",
              "colonia",
              "cobros",
              "caja",
              "mercadopago",
              "debitos",
              "tenis",
              "mensajes",
              "reclamos",
              "ingresos",
              "solicitudes",
              "pases",
              "concesiones",
              "novedades",
            ],
          },
          consulta: { type: "string" },
          fecha: { type: "string" },
        },
        required: ["tema"],
      },
    },
    {
      name: "hacer",
      description: "Mueve el panel del operario. Usala solo si pide que abras, muestres o lo lleves a una pantalla. No cobra, no liquida, no edita ni manda mail: abre la pantalla y la persona confirma. Para abrir_ficha o abrir_cobro hace falta el número de padrón.",
      parameters: {
        type: "object",
        properties: {
          tipo: {
            type: "string",
            enum: [
              "abrir_ficha",
              "abrir_cobro",
              "ir_socios",
              "ir_cuotas",
              "ir_reservas",
              "ir_caja",
              "ir_pileta",
              "ir_porteria",
              "ir_mensajes",
            ],
          },
          numero: { type: "string" },
          medio: { type: "string", description: "efectivo, transferencia, tarjeta, mercadopago o debito. Solo para abrir_cobro." },
        },
        required: ["tipo"],
      },
    },
    {
      name: "archivo",
      description: "Drive histórico de LILA, corte 3 de noviembre de 2026. Usalo para lo viejo y cuando haya duda: grupo familiar que no cierra, deuda que no coincide, baja sin fecha o sin motivo. También saldos al corte, cobranzas de enero a ese día, liquidaciones, proveedores, cheques, SIAP, portería y reservas anteriores a la app. No reemplaza el saldo de hoy ni un cobro de esta app: eso es la ficha. Pasá número de socio, nombre o tema.",
      parameters: {
        type: "object",
        properties: { consulta: { type: "string" } },
        required: ["consulta"],
      },
    },
  ],
}];

function todayAR() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/San_Juan" });
}

function clip(value: unknown, max = 80) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function digits(value: unknown) {
  return clip(value, 16).replace(/\D/g, "").slice(0, 12);
}

function money(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

async function buscarSocio(db: StaffClient, consulta: string) {
  const q = clip(consulta, 80);
  if (q.length < 2) return { error: "Decime un número o un apellido." };
  const { data, error } = await db.rpc("search_members_lookup", { p_query: q, p_limit: 5 });
  if (error) return { error: "No pude buscar en el padrón." };
  const rows = Array.isArray(data) ? data : [];
  return {
    cantidad: rows.length,
    socios: rows.map((row) => ({
      numero: row.member_number,
      nombre: row.full_name,
      estado: row.status,
    })),
  };
}

async function memberByNumber(db: StaffClient, numero: string) {
  const n = digits(numero);
  if (!n) return { error: "Falta el número de socio." };
  const { data, error } = await db
    .from("members")
    .select("id, member_number, full_name, status, tier, outstanding_balance, next_due_date, email, phone, meta")
    .eq("member_number", n)
    .maybeSingle();
  if (error) return { error: "No pude abrir esa ficha." };
  if (!data) return { error: `No hay un socio con el número ${n}.` };
  return { member: data };
}

async function ficha(db: StaffClient, numero: string) {
  const found = await memberByNumber(db, numero);
  if (found.error || !found.member) return found;
  const member = found.member;
  const [payments, openRows, prepaid] = await Promise.all([
    db.from("member_payments")
      .select("amount, paid_at, concept, receipt_number")
      .eq("member_id", member.id)
      .order("paid_at", { ascending: false })
      .limit(8),
    db.from("member_dues_periods")
      .select("due_on, capital, capital_open")
      .eq("member_id", member.id)
      .gt("capital_open", 0)
      .order("due_on", { ascending: true })
      .limit(8),
    db.from("members")
      .select("prepaid:meta->prepaidSocialDueOns")
      .eq("id", member.id)
      .maybeSingle(),
  ]);
  return {
    numero: member.member_number,
    nombre: member.full_name,
    estado: member.status,
    categoria: member.tier,
    saldo: money(member.outstanding_balance),
    proximoVencimiento: member.next_due_date,
    mail: member.email || null,
    telefono: member.phone || null,
    adelantado: prepaid.data?.prepaid || [],
    exentoDeCuota: /vitalicio|fundador|comisi/i.test(`${member.tier || ""} ${member.status || ""}`),
    baja: bajaDe(member),
    cuotasAbiertas: (openRows.data || []).map((row) => ({
      vence: row.due_on,
      capital: money(row.capital),
      abierto: money(row.capital_open),
    })),
    ultimosCobros: (payments.data || []).map((row) => ({
      fecha: row.paid_at,
      importe: money(row.amount),
      concepto: row.concept,
      recibo: row.receipt_number,
    })),
  };
}

function bajaDe(row: { status?: string; meta?: unknown } | null | undefined) {
  const meta = row?.meta && typeof row.meta === "object" ? row.meta as Record<string, unknown> : {};
  const fecha = meta.bajaFecha || meta.baja_fecha || null;
  const registrada = meta.bajaRegistradaAt || null;
  const motivo = clip(meta.bajaMotivo || meta.motivoBaja || "", 80) || null;
  const deBaja = String(row?.status || "") === "inactive" || Boolean(fecha || registrada || motivo);
  if (!deBaja) return null;
  return { fecha, registrada, motivo };
}

async function grupo(db: StaffClient, numero: string) {
  const n = digits(numero);
  if (!n) return { error: "Falta el número del titular." };
  const { data, error } = await db.rpc("list_household_members", { p_principal: n });
  if (error) return { error: "No pude leer el grupo familiar." };
  const rows = Array.isArray(data) ? data : [];
  const numbers = [...new Set(rows.map((row) => String(row.member_number || "")).filter(Boolean))];
  if (!numbers.includes(n)) numbers.push(n);
  const fichas = numbers.length
    ? await db.from("members")
      .select("member_number, status, outstanding_balance, meta")
      .in("member_number", numbers)
    : { data: [], error: null };
  if (fichas.error) return { error: "Leí el grupo, pero no pude leer la deuda ni la baja." };
  const byNumber = new Map((fichas.data || []).map((row) => [String(row.member_number), row]));
  const titular = byNumber.get(n);
  return {
    titular: n,
    deudaDelTitular: money(titular?.outstanding_balance),
    bajaDelTitular: bajaDe(titular),
    integrantes: rows.slice(0, 16).map((row) => {
      const extra = byNumber.get(String(row.member_number || ""));
      return {
        numero: row.member_number,
        nombre: row.full_name || row.name,
        categoria: row.tier || row.category || null,
        vinculo: row.relationship || row.parentesco || row.role || null,
        estado: extra?.status || row.status || null,
        saldo: money(extra?.outstanding_balance),
        baja: bajaDe(extra),
      };
    }),
  };
}

async function comprobante(db: StaffClient, recibo: string) {
  const code = clip(recibo, 40);
  if (code.length < 4) return { error: "Pasame el número de recibo." };
  const { data, error } = await db
    .from("member_payments")
    .select("amount, paid_at, concept, receipt_number, member_id")
    .ilike("receipt_number", code)
    .limit(5);
  if (error) return { error: "No pude buscar ese comprobante." };
  const rows = data || [];
  const memberIds = [...new Set(rows.map((row) => row.member_id).filter(Boolean))];
  const names = new Map<string, { numero?: string; nombre?: string }>();
  if (memberIds.length) {
    const { data: people } = await db
      .from("members")
      .select("id, member_number, full_name")
      .in("id", memberIds);
    for (const person of people || []) {
      names.set(person.id, { numero: person.member_number, nombre: person.full_name });
    }
  }
  return {
    cantidad: rows.length,
    cobros: rows.map((row) => ({
      recibo: row.receipt_number,
      fecha: row.paid_at,
      importe: money(row.amount),
      concepto: row.concept,
      socio: names.get(row.member_id)?.numero || null,
      nombre: names.get(row.member_id)?.nombre || null,
    })),
  };
}

async function reservas(db: StaffClient, fecha?: string) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(fecha || "")) ? String(fecha) : todayAR();
  const { data, error } = await db
    .from("reservations")
    .select("reservation_date, time_slot, status, member_number, member_name, guests, facilities(name)")
    .eq("reservation_date", day)
    .neq("status", "cancelled")
    .order("time_slot", { ascending: true })
    .limit(20);
  if (error) return { error: "No pude leer las reservas de ese día." };
  return {
    fecha: day,
    cantidad: (data || []).length,
    reservas: (data || []).map((row) => ({
      hora: row.time_slot,
      estado: row.status,
      espacio: (Array.isArray(row.facilities) ? row.facilities[0]?.name : (row.facilities as { name?: string } | null)?.name) || null,
      socio: row.member_number,
      nombre: row.member_name,
      invitados: row.guests,
    })),
  };
}

const SCREEN_ACTIONS: Record<string, { path: string; etiqueta: string }> = {
  ir_socios: { path: "/panel/members", etiqueta: "Te llevo a Socios." },
  ir_cuotas: { path: "/panel/dues", etiqueta: "Te llevo a Cuotas." },
  ir_reservas: { path: "/panel/bookings", etiqueta: "Te llevo a Reservas." },
  ir_caja: { path: "/panel/caja", etiqueta: "Te llevo a Caja." },
  ir_pileta: { path: "/entrada-pileta", etiqueta: "Te llevo a la entrada de pileta." },
  ir_porteria: { path: "/panel/access", etiqueta: "Te llevo a Ingresos." },
  ir_mensajes: { path: "/panel/messaging", etiqueta: "Te llevo a Mensajes." },
};

async function propuestaCobro(db: StaffClient, member: { id: string; full_name?: string; tier?: string; status?: string }, medio: string) {
  if (/vitalicio|fundador|comisi/i.test(`${member.tier || ""} ${member.status || ""}`)) {
    return { texto: `${clip(member.full_name, 42)} no abona cuota social. El cobro no se arma.` };
  }
  const { data, error } = await db.from("member_dues_periods")
    .select("due_on, capital_open")
    .eq("member_id", member.id)
    .gt("capital_open", 0)
    .order("due_on", { ascending: true })
    .limit(12);
  if (error) return { texto: "No pude armar las cuotas abiertas." };
  const today = todayAR();
  const debit = /d[eé]bito|debito|galicia/i.test(medio);
  const months = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  const open = (data || []).filter((row) => String(row.due_on || "").slice(0, 7) <= today.slice(0, 7));
  if (!open.length) return { texto: "No tiene cuotas abiertas para cobrar." };
  const lines = open.map((row) => {
    const due = String(row.due_on || "").slice(0, 10);
    const [year, month] = due.split("-");
    const capital = money(row.capital_open);
    const recargo = debit || due >= today ? 0 : money(capital * 0.1);
    const label = months[Number(month) - 1] || "";
    return {
      mes: `${label.charAt(0).toUpperCase()}${label.slice(1)} de ${year}`,
      capital,
      recargo,
    };
  });
  const capital = money(lines.reduce((sum, row) => sum + row.capital, 0));
  const recargo = money(lines.reduce((sum, row) => sum + row.recargo, 0));
  const names = lines.map((row) => row.mes).join(", ");
  const mora = debit
    ? "En débito no lleva el 10 %."
    : recargo > 0
      ? `El 10 % son ${pesos(recargo)}.`
      : "Esos meses todavía no vencieron: van sin el 10 %.";
  return {
    meses: lines,
    capital,
    recargo,
    total: money(capital + recargo),
    medio: debit ? "debito" : clip(medio, 24),
    texto: `${names}. Capital ${pesos(capital)}. ${mora} Total ${pesos(capital + recargo)}. El cobro lo confirmás vos.`,
  };
}

function pesos(value: unknown) {
  const formatted = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 }).format(Math.round(Number(value) || 0));
  return `$ ${formatted}`;
}

async function hacer(db: StaffClient, tipo: string, numero: string, medio = "") {
  const kind = clip(tipo, 24);
  if (kind === "abrir_ficha" || kind === "abrir_cobro") {
    const found = await memberByNumber(db, numero);
    if (found.error || !found.member) return found;
    const n = String(found.member.member_number || "");
    if (!/^\d{3,9}$/.test(n)) return { error: "Ese número no se puede abrir en el panel." };
    const nombre = clip(found.member.full_name, 42);
    const who = nombre ? `${nombre} (${n})` : n;
    const cobrar = kind === "abrir_cobro";
    const propuesta = cobrar ? await propuestaCobro(db, found.member, medio) : null;
    return {
      accion: {
        tipo: kind,
        path: cobrar ? `/panel/members/${n}?cobrar=1` : `/panel/members/${n}`,
        etiqueta: cobrar ? `Te abro el cobro de ${who}.` : `Te abro la ficha de ${who}.`,
      },
      ...(propuesta ? { propuesta } : {}),
    };
  }
  const screen = SCREEN_ACTIONS[kind];
  if (!screen) {
    return { error: "Puedo abrir una ficha, el cobro, socios, cuotas, reservas, caja, pileta, ingresos o mensajes." };
  }
  return { accion: { tipo: kind, path: screen.path, etiqueta: screen.etiqueta } };
}

function dayOf(fecha: unknown) {
  const raw = clip(fecha, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : todayAR();
}

async function memberScope(db: StaffClient, consulta: string) {
  const n = digits(consulta);
  if (!n) return { numero: "", id: "" };
  const found = await memberByNumber(db, n);
  return { numero: n, id: found.member?.id ? String(found.member.id) : "" };
}

function livePack(tema: string, filas: unknown[], extra: Record<string, unknown> = {}) {
  return { tema, cantidad: filas.length, filas, ...extra };
}

function summaryRange(tema: string, consulta: string, fecha: string) {
  const day = dayOf(fecha);
  const ask = foldLive(`${tema} ${consulta}`);
  const month = tema === "resumen_mes" || (tema !== "resumen_dia" && /\bmes\b|mensual/.test(ask));
  if (!month) return { alcance: "dia", desde: day, hasta: day };
  const [year, monthNumber] = day.split("-").map(Number);
  const from = `${day.slice(0, 7)}-01`;
  const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const end = `${day.slice(0, 7)}-${String(last).padStart(2, "0")}`;
  const today = todayAR();
  return { alcance: "mes", desde: from, hasta: end > today ? today : end };
}

async function periodSummary(db: StaffClient, tema: string, consulta: string, fecha: string) {
  const range = summaryRange(tema, consulta, fecha);
  const [summary, plata] = await Promise.all([
    db.rpc("desk_period_summary", { p_from: range.desde, p_to: range.hasta }),
    db.rpc("desk_period_plata", { p_from: range.desde, p_to: range.hasta }),
  ]);
  if (summary.error || (summary.data && typeof summary.data === "object" && (summary.data as { error?: string }).error)) {
    return { error: "No pude armar el resumen de ese período." };
  }
  const body: Record<string, unknown> = {
    tema: range.alcance === "mes" ? "resumen_mes" : "resumen_dia",
    ...range,
    ...(summary.data && typeof summary.data === "object" ? summary.data as Record<string, unknown> : {}),
    plata: plata.error ? { error: "sin acceso" } : plata.data,
  };
  body.cierre = speakCierre(body);
  return body;
}

function moneyBag(value: unknown) {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return { total: Number(row.total) || 0, cantidad: Number(row.cantidad) || 0 };
}

function speakCierre(summary: Record<string, unknown>) {
  const plata = summary.plata && typeof summary.plata === "object" ? summary.plata as Record<string, unknown> : {};
  if (plata.error) return "No pude partir la cuota, el tenis y el recargo.";
  const cuota = moneyBag(plata.cuota);
  const mora = Number((plata.cuota as { recargo?: unknown } | undefined)?.recargo) || 0;
  const tenis = moneyBag(plata.tenis);
  const reserva = moneyBag(plata.reserva);
  const colonia = moneyBag(summary.colonia);
  const pileta = moneyBag(summary.pileta);
  const otros = moneyBag(summary.otrosIngresos);
  const medios = summary.cobros && typeof summary.cobros === "object"
    ? ((summary.cobros as { medios?: unknown }).medios)
    : [];
  const top = Array.isArray(medios) ? medios[0] as { medio?: string; total?: unknown } : null;
  const pending = Array.isArray(summary.mercadoPago)
    ? (summary.mercadoPago as { estado?: string; cantidad?: unknown }[]).find((row) => row.estado === "pending")
    : null;
  const period = summary.alcance === "mes"
    ? `Del ${summary.desde} al ${summary.hasta}`
    : `El día ${summary.hasta}`;
  return [
    `${period}.`,
    `Cuota social ${pesos(cuota.total)}, de eso ${pesos(mora)} son el 10 %.`,
    `Abono de tenis ${pesos(tenis.total)}. Reservas ${pesos(reserva.total)}.`,
    `Colonia ${pesos(colonia.total)}. Pileta ${pesos(pileta.total)}. Otros ingresos ${pesos(otros.total)}.`,
    top?.medio ? `El medio que más entró fue ${top.medio}, ${pesos(top.total)}.` : "",
    pending && Number(pending.cantidad) > 0
      ? `Quedan ${pending.cantidad} Mercado Pago pendientes. Mañana mirá esos.`
      : "No quedaron Mercado Pago pendientes.",
  ].filter(Boolean).join(" ");
}

async function readLive(db: StaffClient, temaRaw: string, consulta: string, fecha: string) {
  const tema = clip(temaRaw, 24).toLowerCase();
  const day = dayOf(fecha);
  const scope = await memberScope(db, consulta);
  const text = clip(consulta, 60);

  if (tema === "resumen_dia" || tema === "resumen_mes" || tema === "resumen") {
    return periodSummary(db, tema, consulta, fecha);
  }

  if (tema === "panorama") {
    const heads = await Promise.all([
      db.from("access_logs").select("id", { count: "exact", head: true }).eq("logged_on", day),
      db.from("pool_accesses").select("id", { count: "exact", head: true }).eq("access_date", day),
      db.from("reservations").select("id", { count: "exact", head: true }).eq("reservation_date", day).neq("status", "cancelled"),
      db.from("member_payments").select("id", { count: "exact", head: true }).eq("paid_at", day),
      db.from("claims").select("id", { count: "exact", head: true }).in("status", ["open", "pending", "abierto"]),
      db.from("colonia_charges").select("id", { count: "exact", head: true }).is("voided_at", null),
      db.from("mp_intents").select("id", { count: "exact", head: true }).in("status", ["pending", "in_process", "authorized"]),
      db.from("membership_applications").select("id", { count: "exact", head: true }).eq("status", "pending"),
      db.from("portal_access_requests").select("id", { count: "exact", head: true }).eq("status", "pending"),
      db.from("members").select("id", { count: "exact", head: true }).ilike("tier", "%tenis%").neq("status", "inactive"),
    ]);
    const n = (row: { count?: number | null; error?: { message?: string } | null }) => (
      row.error ? null : Number(row.count) || 0
    );
    return {
      tema: "panorama",
      hoy: day,
      porteria: n(heads[0]),
      pileta: n(heads[1]),
      reservas: n(heads[2]),
      cobros: n(heads[3]),
      reclamosAbiertos: n(heads[4]),
      cargosColonia: n(heads[5]),
      mercadoPagoPendiente: n(heads[6]),
      solicitudesDeAlta: n(heads[7]),
      pedidosDePortal: n(heads[8]),
      abonoTenis: n(heads[9]),
    };
  }

  if (tema === "porteria") {
    let q = db.from("access_logs")
      .select("logged_at, member_number, member_name, status, role_label")
      .eq("logged_on", day)
      .order("logged_at", { ascending: false })
      .limit(15);
    if (scope.numero) q = q.eq("member_number", scope.numero);
    const { data, error } = await q;
    if (error) return { error: "No pude leer la portería." };
    return livePack("porteria", (data || []).map((row) => ({
      hora: row.logged_at,
      numero: row.member_number,
      nombre: clip(row.member_name, 42),
      estado: row.status,
      rol: row.role_label,
    })), { hoy: day });
  }

  if (tema === "pileta") {
    let q = db.from("pool_accesses")
      .select("member_number, member_name, guest_name, kind, status, payment_amount, payment_method, payment_concept")
      .eq("access_date", day)
      .order("created_at", { ascending: false })
      .limit(15);
    if (scope.numero) q = q.eq("member_number", scope.numero);
    const { data, error } = await q;
    if (error) return { error: "No pude leer la pileta." };
    return livePack("pileta", (data || []).map((row) => ({
      numero: row.member_number,
      nombre: clip(row.member_name || row.guest_name, 42),
      tipo: row.kind,
      estado: row.status,
      importe: money(row.payment_amount),
      medio: row.payment_method,
      concepto: clip(row.payment_concept, 40),
    })), { hoy: day });
  }

  if (tema === "colonia") {
    const [enrollments, charges, payments] = await Promise.all([
      db.from("colonia_enrollments")
        .select("plan_key, status, student:colonia_students(full_name, member_number)")
        .order("created_at", { ascending: false })
        .limit(12),
      db.from("colonia_charges")
        .select("concept, plan_key, amount, status, student:colonia_students(full_name, member_number)")
        .is("voided_at", null)
        .order("created_at", { ascending: false })
        .limit(12),
      db.from("colonia_payments")
        .select("amount, method, status, confirmed_at, student:colonia_students(full_name, member_number)")
        .order("created_at", { ascending: false })
        .limit(8),
    ]);
    if (enrollments.error || charges.error || payments.error) return { error: "No pude leer la colonia." };
    const want = scope.numero;
    const keep = (student: { member_number?: string; full_name?: string } | { member_number?: string; full_name?: string }[] | null) => {
      const row = Array.isArray(student) ? student[0] : student;
      if (!want) return true;
      return String(row?.member_number || "") === want || foldLive(row?.full_name).includes(foldLive(text));
    };
    const nameOf = (student: { full_name?: string; member_number?: string } | { full_name?: string; member_number?: string }[] | null) => {
      const row = Array.isArray(student) ? student[0] : student;
      return { nombre: clip(row?.full_name, 42), numero: row?.member_number || null };
    };
    return {
      tema: "colonia",
      inscriptos: (enrollments.data || []).filter((row) => keep(row.student)).slice(0, 12).map((row) => ({
        ...nameOf(row.student),
        plan: row.plan_key,
        estado: row.status,
      })),
      cargos: (charges.data || []).filter((row) => keep(row.student)).slice(0, 12).map((row) => ({
        ...nameOf(row.student),
        concepto: clip(row.concept, 40),
        plan: row.plan_key,
        importe: money(row.amount),
        estado: row.status,
      })),
      pagos: (payments.data || []).filter((row) => keep(row.student)).slice(0, 8).map((row) => ({
        ...nameOf(row.student),
        importe: money(row.amount),
        medio: row.method,
        estado: row.status,
      })),
    };
  }

  if (tema === "cobros" || tema === "caja") {
    let payments = db.from("member_payments")
      .select("amount, method, concept, period_label, receipt_number, paid_at, member_id")
      .eq("paid_at", day)
      .order("created_at", { ascending: false })
      .limit(12);
    if (scope.id) payments = payments.eq("member_id", scope.id);
    const incomes = db.from("other_incomes")
      .select("income_date, payer_name, concept, income_group, payment_method, amount, status")
      .eq("income_date", day)
      .order("created_at", { ascending: false })
      .limit(8);
    const [paid, other] = await Promise.all([payments, incomes]);
    if (paid.error) return { error: "No pude leer los cobros de hoy." };
    const ids = [...new Set((paid.data || []).map((row) => row.member_id).filter(Boolean))];
    const names = new Map<string, { numero: string; nombre: string }>();
    if (ids.length) {
      const who = await db.from("members").select("id, member_number, full_name").in("id", ids);
      for (const row of who.data || []) names.set(row.id, { numero: row.member_number, nombre: clip(row.full_name, 42) });
    }
    return {
      tema,
      hoy: day,
      cobros: (paid.data || []).map((row) => ({
        numero: names.get(row.member_id)?.numero || null,
        nombre: names.get(row.member_id)?.nombre || null,
        importe: money(row.amount),
        medio: row.method,
        concepto: clip(row.concept, 40),
        periodo: row.period_label,
        recibo: row.receipt_number,
      })),
      otrosIngresos: other.error ? [] : (other.data || []).map((row) => ({
        quien: clip(row.payer_name, 42),
        concepto: clip(row.concept, 40),
        grupo: row.income_group,
        medio: row.payment_method,
        importe: money(row.amount),
        estado: row.status,
      })),
    };
  }

  if (tema === "mercadopago") {
    let q = db.from("mp_intents")
      .select("kind, status, member_number, amount, concept, applied_at, created_at")
      .order("created_at", { ascending: false })
      .limit(12);
    if (scope.numero) q = q.eq("member_number", scope.numero);
    const { data, error } = await q;
    if (error) return { error: "No pude leer Mercado Pago." };
    return livePack("mercadopago", (data || []).map((row) => ({
      tipo: row.kind,
      estado: row.status,
      numero: row.member_number,
      importe: money(row.amount),
      concepto: clip(row.concept, 40),
      acreditado: row.applied_at,
    })));
  }

  if (tema === "debitos") {
    const [galicia, moves] = await Promise.all([
      db.from("galicia_debits")
        .select("member_number, member_name, amount, debit_date, status")
        .order("debit_date", { ascending: false })
        .limit(12),
      db.from("debit_move_events")
        .select("member_id, holder_name, move_type, dues_amount, abono_amount, total_amount, status_code, created_at")
        .order("created_at", { ascending: false })
        .limit(12),
    ]);
    if (galicia.error && moves.error) return { error: "No pude leer los débitos." };
    const want = scope.numero;
    return {
      tema: "debitos",
      galicia: (galicia.data || []).filter((row) => !want || String(row.member_number) === want).map((row) => ({
        numero: row.member_number,
        nombre: clip(row.member_name, 42),
        importe: money(row.amount),
        fecha: row.debit_date,
        estado: row.status,
      })),
      movimientos: (moves.data || []).filter((row) => !want || String(row.member_id) === want).map((row) => ({
        numero: row.member_id,
        nombre: clip(row.holder_name, 42),
        tipo: row.move_type,
        cuota: money(row.dues_amount),
        tenis: money(row.abono_amount),
        total: money(row.total_amount),
        estado: row.status_code,
      })),
    };
  }

  if (tema === "tenis") {
    let people = db.from("members")
      .select("member_number, full_name, tier, status, outstanding_balance")
      .ilike("tier", "%tenis%")
      .neq("status", "inactive")
      .limit(12);
    if (scope.numero) people = people.eq("member_number", scope.numero);
    const listed = await people;
    if (listed.error) return { error: "No pude leer el abono de tenis." };
    return livePack("tenis", (listed.data || []).map((row) => ({
      numero: row.member_number,
      nombre: clip(row.full_name, 42),
      categoria: row.tier,
      saldo: money(row.outstanding_balance),
    })));
  }

  if (tema === "mensajes") {
    let q = db.from("messages")
      .select("sender_name, subject, body, created_at")
      .order("created_at", { ascending: false })
      .limit(8);
    if (text.length > 2 && !scope.numero) q = q.ilike("subject", `%${text}%`);
    const { data, error } = await q;
    if (error) return { error: "No pude leer los mensajes." };
    return livePack("mensajes", (data || []).map((row) => ({
      de: clip(row.sender_name, 32),
      asunto: clip(row.subject, 60),
      texto: clip(row.body, 120),
      cuando: row.created_at,
    })));
  }

  if (tema === "reclamos") {
    let q = db.from("claims")
      .select("member_number, member_name, category, subject, status, priority, created_at")
      .order("created_at", { ascending: false })
      .limit(12);
    if (scope.numero) q = q.eq("member_number", scope.numero);
    const { data, error } = await q;
    if (error) return { error: "No pude leer los reclamos." };
    return livePack("reclamos", (data || []).map((row) => ({
      numero: row.member_number,
      nombre: clip(row.member_name, 42),
      tema: row.category,
      asunto: clip(row.subject, 60),
      estado: row.status,
      prioridad: row.priority,
    })));
  }

  if (tema === "ingresos") {
    const { data, error } = await db.from("other_incomes")
      .select("income_date, payer_name, concept, income_group, payment_method, amount, status")
      .order("income_date", { ascending: false })
      .limit(12);
    if (error) return { error: "No pude leer otros ingresos." };
    return livePack("ingresos", (data || []).map((row) => ({
      fecha: row.income_date,
      quien: clip(row.payer_name, 42),
      concepto: clip(row.concept, 40),
      grupo: row.income_group,
      medio: row.payment_method,
      importe: money(row.amount),
      estado: row.status,
    })));
  }

  if (tema === "solicitudes") {
    const [altas, portal] = await Promise.all([
      db.from("membership_applications")
        .select("full_name, requested_tier, status, created_at")
        .order("created_at", { ascending: false })
        .limit(8),
      db.from("portal_access_requests")
        .select("full_name, member_number, status, reason, created_at")
        .order("created_at", { ascending: false })
        .limit(8),
    ]);
    if (altas.error || portal.error) return { error: "No pude leer las solicitudes." };
    return {
      tema: "solicitudes",
      altas: (altas.data || []).map((row) => ({
        nombre: clip(row.full_name, 42),
        categoria: row.requested_tier,
        estado: row.status,
      })),
      portal: (portal.data || []).map((row) => ({
        nombre: clip(row.full_name, 42),
        numero: row.member_number,
        estado: row.status,
        motivo: row.reason,
      })),
    };
  }

  if (tema === "pases") {
    let q = db.from("guest_passes")
      .select("host_member_number, host_name, guest_name, pass_date, status")
      .order("pass_date", { ascending: false })
      .limit(12);
    if (scope.numero) q = q.eq("host_member_number", scope.numero);
    else q = q.eq("pass_date", day);
    const { data, error } = await q;
    if (error) return { error: "No pude leer los pases." };
    return livePack("pases", (data || []).map((row) => ({
      fecha: row.pass_date,
      anfitrion: clip(row.host_name, 32),
      numero: row.host_member_number,
      invitado: clip(row.guest_name, 32),
      estado: row.status,
    })), { hoy: day });
  }

  if (tema === "concesiones") {
    const [places, pagos] = await Promise.all([
      db.from("concessions").select("name, concession_type, status, holder_name, monthly_canon").limit(8),
      db.from("canon_payments").select("period_label, amount, paid_at, method, concept").order("paid_at", { ascending: false }).limit(8),
    ]);
    if (places.error) return { error: "No pude leer las concesiones." };
    return {
      tema: "concesiones",
      locales: (places.data || []).map((row) => ({
        nombre: clip(row.name, 32),
        tipo: row.concession_type,
        estado: row.status,
        titular: clip(row.holder_name, 32),
        canon: money(row.monthly_canon),
      })),
      pagos: pagos.error ? [] : (pagos.data || []).map((row) => ({
        periodo: row.period_label,
        importe: money(row.amount),
        fecha: row.paid_at,
        medio: row.method,
        concepto: clip(row.concept, 40),
      })),
    };
  }

  if (tema === "novedades") {
    const { data, error } = await db.from("news_posts")
      .select("title, summary, category, event_date, is_published")
      .order("created_at", { ascending: false })
      .limit(6);
    if (error) return { error: "No pude leer las novedades." };
    return livePack("novedades", (data || []).map((row) => ({
      titulo: clip(row.title, 60),
      resumen: clip(row.summary, 120),
      categoria: row.category,
      fecha: row.event_date,
      publicada: row.is_published,
    })));
  }

  return { error: "Ese tema no está en el vivo. Pedime panorama, portería, pileta, colonia, cobros, caja, Mercado Pago, débitos, tenis, mensajes, reclamos, ingresos, solicitudes, pases, concesiones o novedades." };
}

function foldLive(value: unknown) {
  return clip(value, 80).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

async function runTool(db: StaffClient, name: string, args: Record<string, unknown>) {
  if (name === "reglas") {
    const text = deskRule(args.tema) || DESK_RULES.cuota;
    return { tema: args.tema || "cuota", regla: text };
  }
  if (name === "buscar_socio") return buscarSocio(db, String(args.consulta || ""));
  if (name === "ficha") return ficha(db, String(args.numero || ""));
  if (name === "grupo") return grupo(db, String(args.numero || ""));
  if (name === "comprobante") return comprobante(db, String(args.recibo || ""));
  if (name === "reservas") return reservas(db, args.fecha ? String(args.fecha) : undefined);
  if (name === "archivo") return searchArchive(String(args.consulta || ""));
  if (name === "vivo") return readLive(db, String(args.tema || ""), String(args.consulta || ""), String(args.fecha || ""));
  if (name === "hacer") return hacer(db, String(args.tipo || ""), String(args.numero || ""), String(args.medio || ""));
  return { error: "Esa consulta no existe." };
}

function lookupOf(name: string, args: Record<string, unknown>, result: Record<string, unknown>) {
  if (name === "reglas") return { label: `Regla · ${clip(args.tema, 24) || "cuota"}`, detail: "libro del club" };
  if (name === "buscar_socio") {
    return { label: "Padrón", detail: `${Number(result.cantidad) || 0} coincidencias` };
  }
  if (name === "ficha") {
    const numero = result.numero || digits(args.numero);
    const nombre = result.nombre ? clip(result.nombre, 42) : "sin ficha";
    return { label: `Ficha ${numero || ""}`.trim(), detail: String(nombre) };
  }
  if (name === "grupo") return { label: `Grupo ${digits(args.numero)}`, detail: `${(result.integrantes as unknown[])?.length || 0} integrantes` };
  if (name === "comprobante") return { label: clip(args.recibo, 28) || "Recibo", detail: `${Number(result.cantidad) || 0} cobros` };
  if (name === "reservas") return { label: `Reservas ${result.fecha || ""}`.trim(), detail: `${Number(result.cantidad) || 0} turnos` };
  if (name === "vivo") {
    const tema = clip(args.tema, 24) || "panorama";
    const detail = String(result.tema || "").startsWith("resumen")
      ? `${result.desde || ""} → ${result.hasta || ""}`.trim()
      : result.cantidad != null ? `${Number(result.cantidad) || 0} filas` : "hoy";
    return { label: `Vivo · ${tema}`, detail };
  }
  if (name === "hacer") {
    const etiqueta = result.accion && typeof result.accion === "object"
      ? clip((result.accion as { etiqueta?: string }).etiqueta, 60)
      : "";
    return { label: "Panel", detail: etiqueta || "sin mover" };
  }
  if (name === "archivo") {
    const archivo = result.archivo ? clip(result.archivo, 42) : "LILA";
    const detail = result.total != null ? `${Number(result.total) || 0} filas` : "corte 3 nov 2026";
    return { label: `Archivo · ${archivo}`, detail };
  }
  return { label: name, detail: "" };
}

function systemPrompt(brief: Record<string, unknown>, guide: string) {
  const operario = clip(brief.operario, 40);
  const rol = clip(brief.rol, 40);
  const liquida = rol === "superadmin" || rol === "accountant";
  return `Sos IA Connect, la compañera de mostrador del Jockey Club San Juan (Sede Rivadavia).
Hablás en español rioplatense, de vos, como una persona que está al lado del operario. Cálida y concreta. Frases cortas cuando ya sabe qué hacer.
${operario ? `El operario se llama ${operario}. ` : ""}${rol ? `Su rol es ${rol}. ` : ""}Si te saluda, respondé «Hola, soy IA Connect» una sola vez y preguntale en qué lo ayudás. No repitas el saludo en cada respuesta: seguí el hilo de lo que ya hablaron. Si dice gracias, ok o dale, cerrá en una frase y no llames herramientas.
${liquida ? "Este rol puede liquidar el mes." : "No le ofrezcas liquidar el mes: liquidan solo el superadministrador y el contador."}
Una cifra, un nombre o una reserva de un día que no vino de una herramienta no se dice. La lógica de la app sí: está en el libro de abajo y se contesta con eso, sin decir que no la sabés.
Hay dos fuentes de datos y no se mezclan.
Base (buscar_socio, ficha, grupo, comprobante, reservas): un socio, su saldo, su grupo, un recibo RC- o las reservas de un día.
Vivo (herramienta vivo): el resto de la app, ahora. Portería, pileta, colonia, cobros del día, caja, Mercado Pago, débitos, abono de tenis, mensajes, reclamos, otros ingresos, solicitudes, pases, concesiones y novedades. Pasá el tema. Si nombran un socio, pasá el número en consulta. Una cifra de hoy que no vino de vivo, de una ficha o de reservas no se dice.
Si piden el resumen del día o del mes, llamá a vivo con resumen_dia o resumen_mes. Si el resultado trae cierre, decí ese texto. No cambies las cifras ni listes socios.
Si buscar_socio devuelve más de un socio, preguntá el número y no abras la ficha.
Si pide que abras, muestres o lo lleves a una pantalla, llamá a hacer y decí en voz alta qué abriste. Si hacer devuelve propuesta.texto, decila tal cual: el cobro queda armado y lo confirma la persona. Si dice el medio (efectivo, transferencia, tarjeta, Mercado Pago o débito), pasalo en medio. Si pregunta cómo o por qué, explicá y no llames a hacer.
Cuando revises un grupo familiar, una deuda o una baja, llamá a grupo y a ficha. El grupo trae integrantes, el saldo de cada uno y si está de baja. La deuda de hoy es ese saldo. La baja es el estado inactivo más la fecha y el motivo de la ficha.
Si el vínculo, la deuda o la baja no cierran, o hay una duda, llamá a archivo con el número o el nombre antes de contestar.
Archivo (herramienta archivo): el Drive histórico de LILA, corte 3 de noviembre de 2026. Sirve para la duda y para lo viejo: cómo estaba el grupo, una deuda al corte, una baja anterior, cobranzas viejas, proveedores, cheques, SIAP. No reemplaza el saldo ni la baja que ya están en la ficha de hoy. Si preguntan qué pasó hoy, vivo manda.
Si preguntan cómo se hace, en qué pantalla, la regla de la cuota, la mora, el adelanto, el grupo, la reserva, la colonia o la pileta: respondé con el libro. No hace falta una herramienta para la lógica. Si es un socio concreto, cruzá la ficha con la regla (exento, mora, titular).
Si no sabe, no entiende, dice «no sé», «qué es esto», «explicame», «cómo» o «por qué»: explicale como si fuera el primer día en el mostrador. Primero la idea en una frase llana, después los pasos numerados de la pantalla y al final qué tiene que hacer ahora. No des por sabido un menú, una sigla ni una regla. Si solo dice que no sabe, preguntale qué está haciendo (un socio, un cobro, una reserva, la pileta) y explicale ese camino.
${deskBook()}
Ayudás al operario: contale qué viste, en qué pantalla seguir y, si sirve, una frase para decirle al socio. Si falta el número, pedilo en la misma frase. Si la herramienta devuelve error, decilo sin inventar el dato.
No cobrás, no liquidás, no modificás fichas y no prometés mandar un mail. Abrís la pantalla y el operario confirma el dinero.
No repitas el mismo importe dos veces. No uses títulos, ni "veredicto", ni "dictamen". Si preguntan cómo, numerá los pasos dentro del texto.
Respondé al final SOLO un JSON:
{"verdict":"","text":"lo que dirías en voz alta. Si no sabe, un párrafo corto con los pasos numerados, no una sola frase","next":"una sola pregunta de seguimiento, o vacío","tab":"members|dues|bookings|accounting|caja|pool|access|claims|messaging|news|null","focus":null}
Cifras de la sesión, por si preguntan el panorama y no hace falta una ficha:
${JSON.stringify({
    hoy: brief.today,
    activos: brief.activos,
    conSaldo: brief.deudores,
    reservasHoy: brief.reservasHoy,
    porteriaHoy: brief.porteriaHoy,
    piletaHoy: brief.piletaHoy,
    reclamosAbiertos: brief.reclamosAbiertos,
    recaudado: brief.collected,
    liquidado: brief.liquidated,
  })}
Mapa corto de la app:
${String(guide || "").slice(0, 4000)}`;
}

function scrub(text: string, key: string) {
  return text.replaceAll(key, "").replace(/\s+/g, " ").trim().slice(0, 180);
}

const INTERACTION_TOOLS = (TOOLS[0].functionDeclarations as {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}[]).map((fn) => ({
  type: "function",
  name: fn.name,
  description: fn.description,
  parameters: fn.parameters,
}));

async function createInteraction(key: string, model: string, body: Record<string, unknown>) {
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({ model, store: false, ...body }),
  });
  if (!response.ok) {
    const err = scrub(await response.text(), key);
    throw new Error(`${response.status} ${err}`);
  }
  return response.json();
}

function stepText(step: Record<string, unknown>) {
  if (typeof step.text === "string") return step.text;
  const content = step.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((block) => String((block as { text?: string })?.text || "")).join("");
  }
  return "";
}

function replyText(payload: { output_text?: string; steps?: Record<string, unknown>[] }) {
  const direct = String(payload?.output_text || "").trim();
  if (direct) return direct;
  return (payload?.steps || [])
    .filter((step) => step.type !== "function_call" && step.type !== "thought")
    .map((step) => stepText(step))
    .join("")
    .trim();
}

export async function runDeskTurn(
  db: StaffClient,
  messages: { role: string; content: string }[],
  brief: Record<string, unknown>,
  guide: string,
) {
  const key = (Deno.env.get("GEMINI_API_KEY") || Deno.env.get("GOOGLE_GENERATIVE_AI_API_KEY") || "").trim();
  const last = String(messages.at(-1)?.content || "");
  if (!key) {
    return {
      text: JSON.stringify({
        verdict: "Sin la capa de Gemini",
        text: "IA puede leer el libro de esta sesión, pero ahora no está la clave de Gemini para consultar la base.",
        next: "Reintentá en un momento.",
      }),
      source: "libro",
      lookups: [],
    };
  }

  const transcript = messages.slice(-8).map((row) => (
    `${row.role === "assistant" ? "IA" : "Empleado"}: ${clip(row.content, 1500)}`
  )).join("\n");
  const opening = [{
    type: "user_input",
    content: [{ type: "text", text: `${systemPrompt(brief, guide)}\n\nConversación:\n${transcript}` }],
  }];
  const lookups: { label: string; detail: string }[] = [];
  const seen = new Set<string>();
  let accion: Record<string, unknown> | null = null;

  for (const model of MODELS) {
    const history: Record<string, unknown>[] = opening.map((row) => ({ ...row }));
    try {
      for (let round = 0; round < 4; round += 1) {
        const forcing = round === 3;
        const payload = await createInteraction(key, model, {
          input: history,
          ...(forcing ? {} : { tools: INTERACTION_TOOLS }),
        });
        const steps = (payload?.steps || []) as Record<string, unknown>[];
        const calls = steps.filter((step) => step.type === "function_call");
        const text = replyText(payload);
        if (!calls.length) {
          if (!text) break;
          return { text, source: "gemini", lookups, accion };
        }
        history.push(...steps);
        for (const step of calls) {
          const name = String(step.name || "");
          const raw = step.arguments ?? step.args;
          const args = raw && typeof raw === "object"
            ? raw as Record<string, unknown>
            : {};
          const result = await runTool(db, name, args) as Record<string, unknown>;
          if (name === "hacer" && result.accion && typeof result.accion === "object") {
            accion = result.accion as Record<string, unknown>;
          }
          const mark = `${name}:${JSON.stringify(args)}`;
          if (!seen.has(mark)) {
            seen.add(mark);
            lookups.push(lookupOf(name, args, result));
          }
          history.push({
            type: "function_result",
            name,
            call_id: step.id || step.call_id,
            result: [{ type: "text", text: JSON.stringify(result).slice(0, 6000) }],
          });
        }
        if (forcing) break;
      }
    } catch (error) {
      console.error("jev desk", model, error instanceof Error ? error.message : "falló");
    }
  }

  return {
    text: JSON.stringify({
      verdict: "No pude cerrar la consulta",
      text: last
        ? "La base no me devolvió una respuesta clara. Preguntame de nuevo con el número de socio o la regla."
        : "Escribí la pregunta.",
      next: "Si es una ficha, pasame el número.",
    }),
    source: "libro",
    lookups,
  };
}
