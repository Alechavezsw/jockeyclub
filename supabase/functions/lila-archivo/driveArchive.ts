import * as XLSXNS from "npm:xlsx@0.18.5";
import {
  ARCHIVE_CUTOFF,
  ARCHIVE_FOLDER_ID,
  matchRows,
  parseDriveFolderHtml,
  rowsAsObjects,
} from "./driveRank.js";

const XLSX = (XLSXNS as { default?: typeof XLSXNS }).default?.read
  ? (XLSXNS as { default: typeof XLSXNS }).default
  : XLSXNS;

const MAX_BYTES = 1_500_000;

async function listArchive() {
  const response = await fetch(
    `https://drive.google.com/embeddedfolderview?id=${ARCHIVE_FOLDER_ID}`,
    { signal: AbortSignal.timeout(12000) },
  );
  if (!response.ok) throw new Error("listado");
  const files = parseDriveFolderHtml(await response.text());
  if (!files.length) throw new Error("vacio");
  return files as { id: string; name: string }[];
}

async function downloadFile(id: string) {
  const response = await fetch(
    `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`,
    { signal: AbortSignal.timeout(20000) },
  );
  const range = response.headers.get("content-range") || "";
  const total = Number((range.match(/\/(\d+)$/) || [])[1] || response.headers.get("content-length") || 0);
  if (!response.ok || !total || total > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error("grande");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error("grande");
  return bytes;
}

function filesForMember(files: { id: string; name: string }[]) {
  const listado = files.filter((file) => /listado de socios/i.test(file.name));
  const altas = files.filter((file) => /altas y bajas/i.test(file.name));
  return [...listado, ...altas];
}

function readSheet(bytes: Uint8Array, consulta: string) {
  const book = XLSX.read(bytes, { type: "array" });
  let best: ReturnType<typeof matchRows> & { hoja: string } = {
    encabezado: [],
    filas: [],
    total: 0,
    muestra: false,
    hoja: book.SheetNames[0] || "",
  };
  for (const hoja of book.SheetNames.slice(0, 3)) {
    const grid = XLSX.utils.sheet_to_json(book.Sheets[hoja], {
      header: 1,
      raw: false,
      defval: "",
      blankrows: false,
    }) as unknown[][];
    const found = matchRows(grid.slice(0, 8000), consulta, 8);
    if (found.total > best.total) best = { ...found, hoja };
  }
  return best;
}

export async function searchArchive(consulta: string) {
  const q = String(consulta || "").replace(/\s+/g, " ").trim().slice(0, 180);
  const number = (q.match(/\d{4,}/) || [])[0] || "";
  if (!number && q.length < 2) return { error: "Decime el número o el nombre." };
  let files: { id: string; name: string }[];
  try {
    files = await listArchive();
  } catch {
    return { error: "No pude abrir la carpeta de LILA." };
  }
  const ranked = number ? filesForMember(files) : files.slice(0, 4);
  if (!ranked.length) {
    return { error: "La carpeta de LILA no tiene el listado de socios.", corte: ARCHIVE_CUTOFF };
  }
  for (const file of ranked) {
    try {
      const bytes = await downloadFile(file.id);
      if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) continue;
      const found = readSheet(bytes, number || q);
      if (found.total > 0) {
        return {
          fuente: "archivo",
          corte: ARCHIVE_CUTOFF,
          archivo: file.name,
          hoja: found.hoja,
          total: found.total,
          aviso: "Corte del archivo LILA, 3 de noviembre de 2026. El saldo de hoy sale de la ficha.",
          filas: rowsAsObjects(found.encabezado, found.filas),
        };
      }
    } catch {
      /* el siguiente archivo */
    }
  }
  return {
    fuente: "archivo",
    corte: ARCHIVE_CUTOFF,
    archivo: ranked[0].name,
    total: 0,
    aviso: "Ese número no está en el listado de socios de LILA.",
    filas: [],
  };
}
