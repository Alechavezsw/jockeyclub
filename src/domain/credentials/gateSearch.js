/** Índice del padrón para el molinete. Se arma una vez; cada tecla no vuelve a normalizar nombres. */

function fold(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function scoreName(row, textWords) {
  if (!textWords.length || !row.tokens.length) return 0;
  const used = new Set();
  let exact = 0;
  let prefixes = 0;
  for (let w = 0; w < textWords.length; w += 1) {
    const word = textWords[w];
    let exactAt = -1;
    let prefixAt = -1;
    for (let i = 0; i < row.tokens.length; i += 1) {
      if (used.has(i)) continue;
      const token = row.tokens[i];
      if (exactAt < 0 && token === word) exactAt = i;
      else if (prefixAt < 0 && token.startsWith(word)) prefixAt = i;
      if (exactAt >= 0) break;
    }
    if (exactAt >= 0) {
      used.add(exactAt);
      exact += 1;
      prefixes += 1;
      continue;
    }
    if (prefixAt >= 0) {
      used.add(prefixAt);
      prefixes += 1;
      continue;
    }
    if (word.length < 3 || !row.name.includes(word)) return 0;
  }
  if (row.name.startsWith(textWords.join(' '))) return 92;
  if (exact === textWords.length) return 88;
  if (prefixes === textWords.length) return 82;
  return 64;
}

export function buildGateMemberIndex(members = []) {
  const list = members || [];
  const rows = new Array(list.length);
  const exact = new Map();
  for (let i = 0; i < list.length; i += 1) {
    const member = list[i];
    const nro = String(member?.memberId || '').replace(/\D/g, '');
    const dni = String(member?.documentNumber || '').replace(/\D/g, '');
    const name = fold([member?.name, member?.firstName, member?.lastName].filter(Boolean).join(' '));
    const row = {
      member,
      nro,
      dni,
      name,
      tokens: name ? name.split(/\s+/).filter(Boolean) : [],
      active: member?.status === 'active' ? 0 : 1,
    };
    rows[i] = row;
    if (dni && !exact.has(dni)) exact.set(dni, row);
    if (nro && !exact.has(nro)) exact.set(nro, row);
  }
  return { rows, exact };
}

/**
 * El carnet físico a veces trae el DNI, no el Nº de socio.
 * Primero gana el número. Si no está, un solo DNI activo.
 */
export function memberByCredentialCode(members, code) {
  const digits = String(code || '').replace(/\D/g, '');
  if (!/^\d{4,20}$/.test(digits)) return null;
  for (const member of members || []) {
    if (String(member?.memberId || '').replace(/\D/g, '') === digits) return member;
  }
  const docs = [];
  for (const member of members || []) {
    if (String(member?.documentNumber || '').replace(/\D/g, '') === digits) docs.push(member);
  }
  const active = docs.filter((member) => !member?.status || member.status === 'active');
  if (active.length === 1) return active[0];
  if (docs.length === 1) return docs[0];
  return null;
}

/** Primeros socios que coinciden con DNI, número o apellido. El DNI completo no recorre el padrón. */
export function queryGateMemberIndex(index, query, limit = 8, { singleExact = true } = {}) {
  if (!index?.rows) return [];
  const raw = String(query || '').trim();
  if (!raw) return [];
  const digits = raw.replace(/\D/g, '');
  if (singleExact && digits.length >= 7 && /^[\d.\s-]+$/.test(raw)) {
    const hit = index.exact.get(digits);
    if (hit && (hit.dni === digits || hit.nro === digits)) return [hit.member];
  }
  const folded = fold(raw);
  const textWords = [];
  const parts = folded.split(/\s+/);
  for (let i = 0; i < parts.length; i += 1) {
    const letters = parts[i].replace(/[^a-z]/g, '');
    if (letters) textWords.push(letters);
  }
  const scored = [];
  const rows = index.rows;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    let score = 0;
    if (digits && row.dni === digits) score = 100;
    else if (digits && row.nro === digits) score = 90;
    else if (digits.length >= 3 && ((row.dni && row.dni.includes(digits)) || (row.nro && row.nro.includes(digits)))) {
      score = 70;
    }
    if (textWords.length) {
      const nameScore = scoreName(row, textWords);
      if (nameScore > score) score = nameScore;
    }
    if (score > 0) scored.push(row.member, score, row.active, row.name);
  }
  const stride = 4;
  const order = new Array(scored.length / stride);
  for (let i = 0; i < order.length; i += 1) order[i] = i;
  order.sort((ia, ib) => {
    const sa = scored[ia * stride + 1];
    const sb = scored[ib * stride + 1];
    if (sa !== sb) return sb - sa;
    const aa = scored[ia * stride + 2];
    const ab = scored[ib * stride + 2];
    if (aa !== ab) return aa - ab;
    if (!singleExact) {
      return String(scored[ia * stride].name || '').localeCompare(String(scored[ib * stride].name || ''), 'es');
    }
    const na = scored[ia * stride + 3];
    const nb = scored[ib * stride + 3];
    if (na < nb) return -1;
    if (na > nb) return 1;
    return 0;
  });
  const out = [];
  const n = Math.min(limit, order.length);
  for (let i = 0; i < n; i += 1) out.push(scored[order[i] * stride]);
  return out;
}
