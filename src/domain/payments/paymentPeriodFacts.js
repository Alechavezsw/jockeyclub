const MONTHS = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

const MACHINE_LIST = /^(\d{2}\/\d{4})(\s*,\s*\d{2}\/\d{4})*$/;
const YEAR_MONTH = /^(\d{4})-(\d{2})$/;

function joinPhrase(labels) {
  if (labels.length <= 1) return labels[0] || '';
  if (labels.length === 2) return `${labels[0]} y ${labels[1]}`;
  return `${labels.slice(0, -1).join(', ')} y ${labels[labels.length - 1]}`;
}

function monthName(month) {
  const index = Number(month) - 1;
  return index >= 0 && index < 12 ? MONTHS[index] : '';
}

/** Texto visible. No usa la fecha de pago como período. */
export function displayPeriodLabel(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (MACHINE_LIST.test(text)) {
    const names = text.split(',').map((part) => {
      const [mm, yyyy] = part.trim().split('/');
      const name = monthName(mm);
      return name ? `${name} de ${yyyy}` : part.trim();
    });
    return joinPhrase(names);
  }
  const ym = text.match(YEAR_MONTH);
  if (ym) {
    const name = monthName(ym[2]);
    return name ? `${name} de ${ym[1]}` : text;
  }
  return text;
}

/** El rótulo, histórico o nuevo, nombra ese año y mes. */
export function periodLabelCoversMonth(label, year, month) {
  const text = String(label || '');
  const yyyy = String(year || '');
  const mm = String(month || '').padStart(2, '0');
  if (!yyyy || mm.length !== 2) return false;
  if (text.includes(`${mm}/${yyyy}`)) return true;
  if (text.includes(`${yyyy}-${mm}`)) return true;
  const name = monthName(mm);
  return Boolean(name && text.toLowerCase().includes(`${name.toLowerCase()} de ${yyyy}`));
}

/** Meses estructurados guardados aparte del texto. */
export function coveredPeriodKeys(payment) {
  const rows = payment?.meta?.coveredPeriods || payment?.coveredPeriods;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const year = Number(row?.year);
    const month = Number(row?.month);
    if (!year || !month) return [];
    return [`${year}-${String(month).padStart(2, '0')}`];
  });
}
