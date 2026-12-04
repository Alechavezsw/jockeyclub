/**
 * Cobros de débito ya acreditados (Visa / Mastercard, crédito y débito).
 * El listado de planilla es otra cosa: altas, bajas y padrón.
 */

export const REGISTERED_DEBIT_BRANDS = Object.freeze([
  { id: 'VISA', label: 'Visa crédito' },
  { id: 'VISA DEBITO', label: 'Visa débito' },
  { id: 'MASTERCARD', label: 'Mastercard crédito' },
  { id: 'MASTERCARD DEBITO', label: 'Mastercard débito' },
]);

function fold(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Marca del cobro a partir del lote, el archivo o el medio. */
export function registeredDebitBrand(meta = {}) {
  const blob = fold([
    meta.importSource,
    meta.sourceFile,
    meta.methodLabel,
    meta.cardBrand,
    meta.brand,
  ].filter(Boolean).join(' '));
  if (!blob) return '';
  const visa = blob.includes('visa');
  const master = blob.includes('master');
  const debito = blob.includes('debito');
  const credito = blob.includes('credito');
  if (visa && debito) return 'VISA DEBITO';
  if (visa && credito) return 'VISA';
  if (master && debito) return 'MASTERCARD DEBITO';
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
