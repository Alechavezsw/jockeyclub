import * as XLSXNS from "npm:xlsx@0.18.5";
import {
  ARCHIVE_CUTOFF,
  ARCHIVE_FOLDER_ID,
  matchRows,
  parseDriveFolderHtml,
  rankArchiveFiles,
  rowsAsObjects,
} from "./driveRank.js";

const XLSX = (XLSXNS as { default?: typeof XLSXNS }).default?.read
  ? (XLSXNS as { default: typeof XLSXNS }).default
  : XLSXNS;

const MAX_BYTES = 8_000_000;
const INDEX_TTL_MS = 10 * 60 * 1000;

let indexCache: { at: number; files: { id: string; name: string }[] } | null = null;

async function listArchive() {
  if (indexCache && Date.now() - indexCache.at < INDEX_TTL_MS) return indexCache.files;
  const response = await fetch(
    `https://drive.google.com/embeddedfolderview?id=${ARCHIVE_FOLDER_ID}`,
    { signal: AbortSignal.timeout(15000) },
  );
  if (!response.ok) throw new Error("listado");
  const files = parseDriveFolderHtml(await response.text());
  if (!files.length) throw new Error("vacío");
  indexCache = { at: Date.now(), files };
  return files;
}

async function downloadFile(id: string) {
  const response = await fetch(
    `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`,
    { signal: AbortSignal.timeout(25000) },
  );
  if (!response.ok) throw new Error("descarga");
  const length = Number(response.headers.get("content-length") || 0);
  if (length > MAX_BYTES) throw new Error("grande");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error("grande");
  return bytes;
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
  for (const hoja of book.SheetNames.slice(0, 4)) {
    const grid = XLSX.utils.sheet_to_json(book.Sheets[hoja], {
      header: 1,
      raw: false,
      defval: "",
      blankrows: false,
    }) as unknown[][];
    const found = matchRows(grid.slice(0, 15000), consulta, 8);
    const better = found.total > best.total || (best.total === 0 && found.muestra && !best.muestra);
    if (better) best = { ...found, hoja };
  }
  return best;
}

function pack(
  file: { name: string },
  found: ReturnType<typeof matchRows> & { hoja?: string },
) {
  return {
    fuente: "archivo",
    corte: ARCHIVE_CUTOFF,
    archivo: file.name,
    hoja: found.hoja || null,
    total: found.total,
    muestra: found.muestra,
    aviso: found.muestra
      ? "Mostré una muestra. Pasame número de socio o nombre para acotar."
      : "Corte del archivo LILA. El saldo y los cobros de hoy salen de la base, no de este Excel.",
    filas: rowsAsObjects(found.encabezado, found.filas),
  };
}

export async function searchArchive(consulta: string) {
  const q = String(consulta || "").replace(/\s+/g, " ").trim().slice(0, 180);
  if (q.length < 2) return { error: "Decime qué buscar en el archivo: un número, un nombre o un tema." };
  let files: { id: string; name: string }[];
  try {
    files = await listArchive();
  } catch {
    return { error: "No pude abrir la carpeta histórica." };
  }
  if (/catalogo|catálogo|qué hay|que hay|lista de archivos/i.test(q)) {
    return {
      fuente: "archivo",
      corte: ARCHIVE_CUTOFF,
      aviso: "Exportación LILA. Sirve para el archivo. Los casos de hoy se leen en la base.",
      archivos: files.map((file) => file.name),
    };
  }
  const ranked = rankArchiveFiles(files, q);
  if (!ranked.length) {
    return {
      fuente: "archivo",
      corte: ARCHIVE_CUTOFF,
      aviso: "No ubiqué un archivo para eso. Los casos nuevos están en la base.",
      archivos: files.map((file) => file.name).slice(0, 16),
    };
  }
  for (const file of ranked) {
    try {
      const bytes = await downloadFile(file.id);
      if (/\.txt$/i.test(file.name)) {
        const texto = new TextDecoder().decode(bytes).replace(/\s+/g, " ").trim().slice(0, 3500);
        return { fuente: "archivo", corte: ARCHIVE_CUTOFF, archivo: file.name, texto };
      }
      if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
        continue;
      }
      const found = readSheet(bytes, q);
      if (found.total > 0 || found.muestra) return pack(file, found);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message === "grande") {
        return { error: `«${file.name}» es demasiado grande para leerlo de una vez. Acotá por número de socio.` };
      }
    }
  }
  return {
    fuente: "archivo",
    corte: ARCHIVE_CUTOFF,
    archivo: ranked[0].name,
    total: 0,
    aviso: "En el archivo no aparece esa búsqueda. Si es un caso de hoy, leé la ficha en la base.",
    filas: [],
  };
}
