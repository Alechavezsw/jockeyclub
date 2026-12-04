export const ARCHIVE_FOLDER_ID = "1lWxCrO3dfbbi0zEIffJnL729iYhZ9KtZ";
export const ARCHIVE_CUTOFF = "2026-11-03";

const TOPICS = [
  { keys: ["grupo familiar", "grupos familiares", "grupo"], file: /saldos de grupos familiares/i },
  { keys: ["proveedor", "proveedores"], file: /proveedores/i },
  { keys: ["deuda mes", "mes a mes", "deudas"], file: /deudas mes a mes/i },
  { keys: ["cuenta corriente detallada", "detalle de cuenta"], file: /cuenta corriente detallada/i },
  { keys: ["saldo", "saldos", "debe", "deben"], file: /saldos de cuentas corrientes/i },
  { keys: ["alta", "altas", "baja", "bajas"], file: /altas y bajas/i },
  { keys: ["listado", "padron", "padrón", "domicilio"], file: /listado de socios/i },
  { keys: ["cobranza", "cobranzas", "cobro", "cobros"], file: /cobranzas 2026/i },
  { keys: ["liquidacion noviembre", "liquidación noviembre"], file: /liquidacion noviembre/i },
  { keys: ["liquidacion octubre", "liquidación octubre"], file: /liquidacion octubre/i },
  { keys: ["balance"], file: /balance mensual resumido/i },
  { keys: ["reserva", "reservas", "turno", "turnos"], file: /^LILA - Reservas/i },
  { keys: ["porteria", "portería", "estacionamiento"], file: /porteria/i },
  { keys: ["caja"], file: /movimientos de caja detalle/i },
  { keys: ["cheque", "cheques"], file: /cheques/i },
  { keys: ["recargo", "recargos"], file: /recargos/i },
  { keys: ["bonificacion", "bonificación", "bonificaciones"], file: /bonificaciones/i },
  { keys: ["descuento", "descuentos"], file: /descuentos y extras/i },
  { keys: ["banco", "bancos", "bancaria"], file: /cuentas bancarias/i },
  { keys: ["siap", "afip"], file: /siap/i },
  { keys: ["retencion", "retención", "retenciones"], file: /retenciones/i },
  { keys: ["credito", "crédito", "creditos", "créditos"], file: /creditos comprados/i },
  { keys: ["codigo electronico", "código electrónico"], file: /codigos electronicos/i },
  { keys: ["aplicacion", "aplicación"], file: /socios con aplicacion/i },
  { keys: ["contable familiar"], file: /contable socio familiar/i },
  { keys: ["contable individual"], file: /contable socio individual/i },
  { keys: ["leeme", "instrucciones del archivo"], file: /^LEEME\.txt$/i },
];

const ROW_STOP = new Set([
  "socio", "socios", "saldo", "saldos", "archivo", "drive", "lila", "cuota", "hoy", "ahora",
  "base", "ficha", "numero", "del", "los", "las", "una", "uno", "por", "que", "como", "estaba",
  "historico", "corte", "noviembre", "octubre", "enero", "debe", "deben", "grupo", "familiar",
  "cobro", "cobros", "reserva", "reservas", "caja", "para", "con", "sin", "sus", "ese", "esa",
]);

export function fold(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseDriveFolderHtml(html) {
  const re = /id="entry-([^"]+)"[\s\S]*?flip-entry-title">([^<]+)/g;
  const files = [];
  let match;
  const source = String(html || "");
  while ((match = re.exec(source))) {
    const name = match[2].replace(/\s+/g, " ").trim();
    if (name) files.push({ id: match[1], name });
  }
  return files;
}

export function rankArchiveFiles(files, consulta) {
  const q = fold(consulta);
  const scored = (files || []).map((file) => {
    let score = 0;
    for (const topic of TOPICS) {
      if (!topic.file.test(file.name)) continue;
      for (const key of topic.keys) {
        if (q.includes(fold(key))) score += fold(key).length;
      }
    }
    if (q.includes("saldo") && fold(file.name).includes("saldos de")) score += 8;
    return { file, score };
  }).sort((a, b) => b.score - a.score || a.file.name.localeCompare(b.file.name));
  const ranked = scored.filter((row) => row.score > 0).slice(0, 2).map((row) => row.file);
  if (ranked.length) return ranked;
  const numbers = String(consulta || "").match(/\d{4,}/g) || [];
  if (!numbers.length) return [];
  return (files || []).filter((file) => (
    /saldos de cuentas corrientes|listado de socios|deudas mes a mes/i.test(file.name)
  )).slice(0, 2);
}

export function queryNeedles(consulta) {
  const raw = String(consulta || "");
  const numbers = [...new Set((raw.match(/\d{4,}/g) || []))];
  const words = [...new Set(
    fold(raw).split(/[^a-z0-9]+/).filter((word) => word.length >= 4 && !ROW_STOP.has(word) && !/^\d+$/.test(word)),
  )];
  return { numbers, words };
}

function clipCell(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
}

export function matchRows(grid, consulta, limit = 8) {
  const rows = Array.isArray(grid) ? grid : [];
  if (!rows.length) return { encabezado: [], filas: [], total: 0, muestra: false };
  const header = (rows[0] || []).slice(0, 14).map((cell, index) => clipCell(cell) || `col${index + 1}`);
  const body = rows.slice(1);
  const { numbers, words } = queryNeedles(consulta);
  const hits = [];
  let total = 0;
  const wantFilter = numbers.length > 0 || words.length > 0;
  for (const raw of body) {
    const row = (Array.isArray(raw) ? raw : []).slice(0, 14).map(clipCell);
    if (!wantFilter) continue;
    const digits = row.map((cell) => cell.replace(/\D/g, ""));
    const blob = fold(row.join(" "));
    const numberOk = !numbers.length || numbers.some((n) => digits.some((d) => d === n));
    const wordOk = !words.length || words.every((word) => blob.includes(word));
    if (!numberOk || !wordOk) continue;
    total += 1;
    if (hits.length < limit) hits.push(row);
  }
  if (!wantFilter) {
    return {
      encabezado: header,
      filas: body.slice(0, limit).map((raw) => (Array.isArray(raw) ? raw : []).slice(0, 14).map(clipCell)),
      total: body.length,
      muestra: true,
    };
  }
  return { encabezado: header, filas: hits, total, muestra: false };
}

export function rowsAsObjects(header, filas) {
  return filas.map((row) => {
    const obj = {};
    header.forEach((key, index) => {
      const value = row[index];
      if (value) obj[key] = value;
    });
    return obj;
  });
}
