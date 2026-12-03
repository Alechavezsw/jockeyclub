const MONTHS = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

const MACHINE_LIST = /^(\d{2}\/\d{4})(\s*,\s*\d{2}\/\d{4})*$/;
const YEAR_MONTH = /^(\d{4})-(\d{2})$/;

function joinPhrase(labels: string[]) {
  if (labels.length <= 1) return labels[0] || "";
  if (labels.length === 2) return `${labels[0]} y ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")} y ${labels[labels.length - 1]}`;
}

/** Misma regla que src/domain/payments/paymentPeriodFacts.js. No usa paid_at. */
export function displayPeriodLabel(value: string | null | undefined) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (MACHINE_LIST.test(text)) {
    const names = text.split(",").map((part) => {
      const [mm, yyyy] = part.trim().split("/");
      const name = MONTHS[Number(mm) - 1];
      return name ? `${name} de ${yyyy}` : part.trim();
    });
    return joinPhrase(names);
  }
  const ym = text.match(YEAR_MONTH);
  if (ym) {
    const name = MONTHS[Number(ym[2]) - 1];
    return name ? `${name} de ${ym[1]}` : text;
  }
  return text;
}
