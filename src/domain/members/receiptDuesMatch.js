/**
 * El comprobante elige meses solo si el importe cierra con cuotas enteras,
 * desde la más vieja, sin saltear. Si no cierra, no marca nada.
 */
export function matchReceiptToDuesMonths(parse, choices = []) {
  const amount = Number(parse?.amount);
  if (!parse || !(amount > 0)) return null;
  const confidence = Number(parse.confidence);
  if (Number.isFinite(confidence) && confidence < 0.4) return null;

  const rows = [...(choices || [])]
    .filter((row) => Number(row?.payable) > 0.01 && String(row?.dueOn || '').length >= 7)
    .sort((a, b) => String(a.dueOn).localeCompare(String(b.dueOn)));
  if (!rows.length) return null;

  const named = [...new Set(
    (Array.isArray(parse.coveredMonths) ? parse.coveredMonths : [])
      .map((value) => String(value || '').slice(0, 7))
      .filter((value) => /^\d{4}-\d{2}$/.test(value)),
  )].sort();

  if (named.length) {
    const wanted = rows.filter((row) => named.includes(String(row.dueOn).slice(0, 7)));
    if (wanted.length !== named.length) {
      return { ok: false, reason: 'El comprobante nombra un mes que no está para cobrar.' };
    }
    const prefix = rows.slice(0, wanted.length);
    const same = prefix.every((row, index) => String(row.dueOn).slice(0, 7) === String(wanted[index].dueOn).slice(0, 7));
    if (!same) {
      return { ok: false, reason: 'Hay cuotas anteriores sin pagar. No se saltea el mes.' };
    }
    return close(prefix, amount) || { ok: false, reason: 'El importe no cierra con esos meses.' };
  }

  return closePrefix(rows, amount);
}

function rowKey(row) {
  return row.selectKey || String(row.dueOn).slice(0, 10);
}

function close(rows, amount) {
  const total = rows.reduce((sum, row) => sum + Number(row.payable), 0);
  if (Math.abs(Math.round(total * 100) / 100 - amount) > 1) return null;
  return {
    ok: true,
    dueOns: rows.map(rowKey),
    dates: rows.map((row) => String(row.dueOn).slice(0, 10)),
  };
}

function closePrefix(rows, amount) {
  const picked = [];
  let sum = 0;
  for (const row of rows) {
    picked.push(row);
    sum = Math.round((sum + Number(row.payable)) * 100) / 100;
    if (Math.abs(sum - amount) <= 1) return close(picked, amount);
    if (sum > amount + 1) return { ok: false, reason: 'El importe no cierra con cuotas enteras.' };
  }
  return { ok: false, reason: 'El importe no cierra con cuotas enteras.' };
}
