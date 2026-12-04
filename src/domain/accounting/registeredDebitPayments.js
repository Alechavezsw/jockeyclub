/**
 * Cobros de débito ya acreditados (Visa / Mastercard, crédito y débito).
 * El listado de planilla es otra cosa: altas, bajas y padrón.
 */

export const REGISTERED_DEBIT_BRANDS = Object.freeze([
  { id: 'VISA', label: 'Visa crédito' },
  { id: 'VISA DEBITO', label: 'Visa débito' },
  { id: 'MASTERCARD', label: 'Mastercard crédito' },
  { id: 'DATA', label: 'DATA' },
]);

function fold(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * La carpeta de diciembre nombra los archivos, no el lote interno.
 * `visa-debito-202612` es Visa diciembre (crédito): 395 cobros, el mismo total del archivo.
 * El complementario es Visa débito. Master diciembre es crédito. DATA es DATA.
 */
export function registeredDebitBrand(meta = {}) {
  const blob = fold([
    meta.importSource,
    meta.sourceFile,
    meta.sourceSheet,
    meta.methodLabel,
    meta.cardBrand,
    meta.brand,
  ].filter(Boolean).join(' '));
  if (!blob) return '';
  if (blob.includes('visa-debito-202612-complementario') || blob.includes('visa debito diciembre')) return 'VISA DEBITO';
  if (blob.includes('visa-debito-202612') || blob.includes('visa diciembre')) return 'VISA';
  if (blob.includes('data diciembre') || blob === 'data') return 'DATA';
  if (blob.includes('mastercard-debito') || blob.includes('master diciembre') || blob.includes('mastercard credito')) return 'MASTERCARD';
  const visa = blob.includes('visa');
  const master = blob.includes('master');
  const debito = blob.includes('debito');
  const credito = blob.includes('credito');
  if (visa && debito) return 'VISA DEBITO';
  if (visa && credito) return 'VISA';
  if (master && credito) return 'MASTERCARD';
  if (visa) return 'VISA';
  if (master) return 'MASTERCARD';
  return '';
}

export function registeredDebitPaymentFromRow(row) {
  if (!row?.id) return null;
  const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
  const member = Array.isArray(row.members) ? row.members[0] : row.members;
  return {
    id: row.id,
    amount: Number(row.amount) || 0,
    paidAt: String(row.paid_at || '').slice(0, 10),
    concept: String(row.concept || ''),
    receipt: String(row.receipt_number || ''),
    memberId: String(member?.member_number || ''),
    holderName: String(member?.full_name || meta.sheetName || ''),
    sourceFile: String(meta.sourceFile || ''),
    importSource: String(meta.importSource || ''),
    brand: registeredDebitBrand(meta),
  };
}

/** Las cuatro marcas, aunque el mes no tenga filas de alguna. */
export function groupRegisteredDebitPayments(rows = []) {
  const buckets = new Map(REGISTERED_DEBIT_BRANDS.map((brand) => [brand.id, []]));
  const others = [];
  for (const row of rows || []) {
    if (buckets.has(row?.brand)) buckets.get(row.brand).push(row);
    else others.push(row);
  }
  const groups = REGISTERED_DEBIT_BRANDS.map((brand) => {
    const list = buckets.get(brand.id);
    const amount = list.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
    return { ...brand, rows: list, amount };
  });
  if (others.length) {
    groups.push({
      id: 'OTRO',
      label: 'Otros débitos',
      rows: others,
      amount: others.reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
    });
  }
  return groups;
}

/** Fila de la planilla de aplicación (sin número de tarjeta) lista para el listado. */
export function presentationRowToPayment(row) {
  if (!row) return null;
  const brand = registeredDebitBrand({
    sourceFile: row.sourceSheet,
    sourceSheet: row.sourceSheet,
    brand: row.brand,
  });
  if (!brand) return null;
  return {
    id: row.id,
    amount: Number(row.totalAmount) || 0,
    paidAt: String(row.dueDate || '').slice(0, 10),
    concept: row.note || row.sourceSheet || '',
    receipt: row.receipt || '',
    memberId: String(row.memberId || ''),
    holderName: row.holderName || '',
    sourceFile: row.sourceSheet || '',
    importSource: '',
    brand,
  };
}
