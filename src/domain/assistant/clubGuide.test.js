import { describe, expect, it } from 'vitest';
import { matchManualLessons } from './appManual';
import {
  answerFromBrief,
  buildJevBrief,
  composeInsight,
  guideForPrompt,
  matchGuideTopics,
  mergeJevReply,
  monthReading,
  openingReviewBriefing,
  reviewQueueForPrompt,
  teachFromQuery,
} from './clubGuide';
import { memberFacts } from './memberFacts';

describe('clubGuide', () => {
  it('enseña a liquidar desde Cuotas', () => {
    expect(teachFromQuery('cómo liquido las cuotas')).toMatch(/Cuotas/);
    expect(matchGuideTopics('padrón del socio')[0].id).toBe('socios');
  });

  it('conoce el resto del club, no solo cuotas', () => {
    expect(matchGuideTopics('dónde está el personal')[0].id).toBe('personal');
    expect(matchGuideTopics('libro diario')[0].id).toBe('diario');
    expect(matchGuideTopics('acceso qr molinete')[0].id).toBe('acceso-qr');
    expect(matchGuideTopics('concesiones del club')[0].id).toBe('concesiones');
    expect(matchGuideTopics('portal del socio reserva')[0].id).toBe('portal-socio');
    expect(teachFromQuery('cómo publico una novedad')).toMatch(/Revista|Novedades/);
    expect(matchGuideTopics('configuración del sistema sede')[0].id).toBe('configuracion');
  });

  it('ordena cada módulo por el término propio y no por una palabra genérica', () => {
    expect(matchGuideTopics('concesiones')[0].id).toBe('concesiones');
    expect(matchGuideTopics('canon de la concesión')[0].id).toBe('concesiones');
    expect(matchGuideTopics('pileta')[0].id).toBe('pileta');
    expect(matchGuideTopics('canon de pileta')[0].id).toBe('pileta');
    expect(matchGuideTopics('tenis')[0].id).toBe('reservas');
    expect(matchGuideTopics('cuotas sociales')[0].id).toBe('cuotas');
    expect(matchGuideTopics('reservas')[0].id).toBe('reservas');
    expect(matchGuideTopics('contabilidad')[0].id).toBe('contabilidad');
    expect(matchGuideTopics('caja')[0].id).toBe('caja');
    expect(matchGuideTopics('socios')[0].id).toBe('socios');

    const mercado = matchGuideTopics('mercado pago').slice(0, 2).map((topic) => topic.id);
    expect(mercado).toEqual(expect.arrayContaining(['configuracion', 'otros-ingresos']));
    expect(mercado).not.toContain('ingresos-pileta');
    expect(matchManualLessons('mercado pago')[0].id).toBe('mercado-pago');
    expect(matchManualLessons('colonia de verano')[0].id).toBe('colonia');
    expect(matchGuideTopics('colonia de verano').some((topic) => topic.id === 'pileta')).toBe(false);

    const canon = matchGuideTopics('canon');
    const top = canon[0].hits;
    const tied = canon.filter((topic) => topic.hits === top).map((topic) => topic.id);
    expect(tied).toEqual(expect.arrayContaining(['pileta', 'concesiones']));

    expect(matchGuideTopics('pilleta')[0].id).toBe('pileta');
    expect(matchGuideTopics('concesioens')[0].id).toBe('concesiones');
    expect(matchGuideTopics('contavilidad')[0].id).toBe('contabilidad');
    expect(matchGuideTopics('rezervas')[0].id).toBe('reservas');
  });

  it('si piden el manual, abre el oficio y no un recuento', () => {
    const manual = composeInsight('manual de la app', {});
    expect(manual.room).toBe('manual');
    const cobrar = composeInsight('cómo cobro un socio', {});
    expect(cobrar.go).toBe('members');
    expect(cobrar.text).toMatch(/1\./);
  });

  it('lleva reclamos y caja a su sección', () => {
    expect(composeInsight('cuántos reclamos hay', { reclamosAbiertos: 4 }).go).toBe('claims');
    expect(composeInsight('dónde está la tesorería de caja', {}).go).toBe('operation');
    expect(composeInsight('dónde está la tesorería de caja', {}).focus).toBe('cash');
    expect(composeInsight('dónde está la tesorería de caja', {}).text).toMatch(/1\./);
  });

  it('arma un dato del mes sin inventar', () => {
    const text = answerFromBrief('cuánto se recaudó y liquidó', {
      monthLabel: 'octubre de 2026',
      collected: 1167600,
      liquidated: 63233000,
      today: '2026-10-03',
    });
    expect(text).toMatch(/1\.167\.600|1167600/);
    expect(text).toMatch(/63\.233\.000|63233000/);
  });

  it('lee el mes con avance y hueco', () => {
    const reading = monthReading({
      monthLabel: 'octubre de 2026',
      collected: 34415933,
      liquidated: 63233000,
      today: '2026-10-03',
    });
    expect(reading.pct).toBe(54);
    expect(reading.rest).toBe(28817067);
    expect(reading.verdict).toMatch(/tiempo|54%/);
  });

  it('prioriza cobrar si el mes está abierto', () => {
    const insight = composeInsight('qué conviene mirar ahora', {
      monthLabel: 'octubre de 2026',
      collected: 34415933,
      liquidated: 63233000,
      today: '2026-10-03',
      fichas: 1461,
      deudores: 564,
    });
    expect(insight.go).toBe('dues');
    expect(insight.verdict).toMatch(/hueco|cobrar/i);
  });

  it('cuenta el día de reservas y reclamos sin inventar', () => {
    const brief = buildJevBrief({
      today: '2026-10-03',
      reservations: [
        { date: '2026-10-03', status: 'confirmed' },
        { date: '2026-10-03', status: 'cancelled' },
        { date: '2026-10-02', status: 'confirmed' },
      ],
      claims: [{ status: 'open' }, { status: 'closed' }],
    });
    expect(brief.reservasHoy).toBe(1);
    expect(brief.reclamosAbiertos).toBe(1);
  });

  it('una duda se contesta con la lección, no con un recuento del día', () => {
    const duda = composeInsight('por qué no deja pasar a un socio en la puerta', { porteriaHoy: 40 });
    expect(duda.text).toMatch(/MORA/);
    expect(duda.go).toBe('qr_gate');
    const pileta = composeInsight('por qué un socio no puede pagar pileta', {});
    expect(pileta.text).toMatch(/mora/i);
  });

  it('con un socio consultado contesta desde su ficha', () => {
    const facts = memberFacts({
      memberId: '1001',
      name: 'Ana Pérez',
      status: 'active',
      tier: 'socio_familiar',
      outstandingBalance: 70000,
      nextDueDate: '2026-10-10',
      lastPaymentDate: '2026-08-12',
    }, { today: '2026-10-20' });
    const insight = composeInsight('por qué no puede pagar pileta', {}, { member: facts });
    expect(insight.verdict).toMatch(/1001/);
    expect(insight.text).toMatch(/pileta/i);
  });

  it('el prompt de Gemini entra en el límite del servidor y trae las reglas de contestación', () => {
    const facts = memberFacts({
      memberId: '1002',
      name: 'Luis Pérez',
      status: 'active',
      tier: 'socio_familiar',
      familyPrincipalNumber: '1001',
    }, { today: '2026-10-20' });
    const guide = guideForPrompt('por qué el socio 1002 no puede reservar', { member: facts });
    expect(guide.length).toBeLessThanOrEqual(12000);
    expect(guide).toMatch(/CÓMO CONTESTAR/);
    expect(guide).toMatch(/SOCIO CONSULTADO/);
    expect(guide).toMatch(/ADHERENTE/);
    expect(guide).toMatch(/reservas las hace el titular/);
    expect(guideForPrompt('cobrar').length).toBeLessThanOrEqual(12000);
  });

  it('el prompt de Revisión incluye la cola para que Gemini priorice', () => {
    const items = [
      { id: 'unidentified', title: '2 cobranzas sin identificar', detail: 'Sin socio', why: 'Imputar', tab: 'operation', focus: 'unidentified', count: 2 },
      { id: 'no-name', title: '1 ficha sin nombre', detail: 'Falta el apellido', tab: 'members', count: 1 },
    ];
    expect(reviewQueueForPrompt(items)).toMatch(/REVISIÓN PENDIENTE/);
    expect(reviewQueueForPrompt(items)).toMatch(/sin identificar/i);
    const withReview = guideForPrompt('priorizá la revisión', { reviewItems: items });
    expect(withReview).toMatch(/REVISIÓN PENDIENTE/);
    expect(withReview.length).toBeLessThanOrEqual(12000);
    expect(openingReviewBriefing({}, items).verdict).toMatch(/2 bloques/);
  });

  it('el libro local manda; el remoto solo rellena si no hay texto local', () => {
    const local = composeInsight('cómo cobro un socio', {});
    const conLocal = mergeJevReply(local, { source: 'gemini', text: 'Abrí la ficha y tocá Cobrar.', tab: 'members' });
    expect(conLocal.text).toBe(local.text);
    expect(conLocal.source).toBe('libro');
    expect(conLocal.go).toBe(local.go || 'members');
    const sinLocal = mergeJevReply(
      { verdict: null, text: '', figures: [], next: null, go: null },
      { source: 'gemini', text: 'Abrí la ficha y tocá Cobrar.', tab: 'members' },
    );
    expect(sinLocal.text).toBe('Abrí la ficha y tocá Cobrar.');
    expect(sinLocal.go).toBe('members');
    expect(sinLocal.source).toBe('libro');
  });
});
