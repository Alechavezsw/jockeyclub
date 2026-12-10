import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Baby,
  CheckCircle2,
  ChevronRight,
  Loader2,
  Wallet,
} from 'lucide-react';
import { ageYearsOn } from '../domain/colonia/coloniaAge';
import ColoniaAccountCheckout from '../components/ColoniaAccountCheckout';
import MercadoPagoCheckout from '../components/MercadoPagoCheckout';
import { repos } from '../data/bootstrap';
import { isSupabaseConfigured } from '../lib/supabase';
import { COLONIA_SEASON_2026_2027, COLONIA_MP_ENABLED } from '../domain/colonia/coloniaConstants';
import { planAmountFor, seasonTariffAmounts } from '../domain/colonia/coloniaTariffs';
import {
  buildMemberColoniaHome,
  buildPortalEnrollmentPayload,
  coloniaBadgeForHouseholdMember,
  coloniaPortalHeroCopy,
  coloniaPortalMemberKind,
  coloniaStatusLabel,
  portalEnabledPlans,
  validatePortalEnrollmentWizard,
} from '../domain/colonia/coloniaPortal';
import { quoteColoniaEnrollmentDue } from '../domain/colonia/coloniaLate';
import { coloniaPlanLabel } from '../domain/colonia/coloniaReceipt';
import { todayISODateAR } from '../lib/arDate';

function PortalDonut({ parts, total }) {
  const sum = parts.reduce((acc, part) => acc + part.value, 0);
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  let walked = 0;
  return (
    <figure className="colonia-donut">
      <svg viewBox="0 0 120 120" role="img" aria-label="Estado de tus inscripciones de Colonia">
        <circle cx="60" cy="60" r={radius} fill="none" stroke="#e4efe8" strokeWidth="14" />
        {sum > 0 ? parts.map((part) => {
          const length = (part.value / sum) * circumference;
          const dash = `${length} ${circumference - length}`;
          const turn = (walked / sum) * 360 - 90;
          walked += part.value;
          if (!part.value) return null;
          return (
            <circle
              key={part.label}
              cx="60"
              cy="60"
              r={radius}
              fill="none"
              stroke={part.color}
              strokeWidth="14"
              strokeDasharray={dash}
              transform={`rotate(${turn} 60 60)`}
            />
          );
        }) : null}
        <text x="60" y="58" textAnchor="middle" className="colonia-donut-num">{total}</text>
        <text x="60" y="74" textAnchor="middle" className="colonia-donut-cap">tuyos</text>
      </svg>
      <figcaption>
        {parts.map((part) => (
          <span key={part.label}><i style={{ background: part.color }} />{part.label}<b>{part.value}</b></span>
        ))}
      </figcaption>
    </figure>
  );
}

function money(n) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  }).format(Number(n) || 0);
}

const STEPS = [
  'Alumno',
  'Datos',
  'Responsable',
  'Emergencia',
  'Retiro',
  'Remera',
  'Actividad',
  'Plan',
  'Importes',
  'Confirmar',
];

const EMPTY_STUDENT = {
  fullName: '',
  documentNumber: '',
  birthDate: '',
  memberKind: 'socio',
  memberNumber: '',
  memberUuid: null,
  shirtSize: '',
};
const EMPTY_GUARDIAN = {
  fullName: '',
  documentNumber: '',
  relationship: 'Padre/Madre',
  phone: '',
  email: '',
  emergencyContact: '',
  authorizedPickup: '',
};

/**
 * Mi cuenta → Colonia. Autogestión del socio; backend colonia_* compartido.
 */
export default function ColoniaPortalView({
  member,
  household: householdProp = [],
  setCurrentView,
}) {
  const [loading, setLoading] = useState(true);
  const [seasons, setSeasons] = useState([]);
  const [tariffs, setTariffs] = useState([]);
  const [enrollments, setEnrollments] = useState([]);
  const [household, setHousehold] = useState(householdProp || []);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [mode, setMode] = useState('home'); // home | enroll | account
  const [step, setStep] = useState(1);
  const [student, setStudent] = useState(EMPTY_STUDENT);
  const [guardian, setGuardian] = useState(EMPTY_GUARDIAN);
  const [planKey, setPlanKey] = useState('cuota');
  const [busy, setBusy] = useState(false);
  const [selectedEnrollmentId, setSelectedEnrollmentId] = useState(null);
  const [charges, setCharges] = useState([]);
  const [payments, setPayments] = useState([]);
  const [transferRef, setTransferRef] = useState('');
  const [transferAmount, setTransferAmount] = useState('');

  const [accountDetails, setAccountDetails] = useState(null);
  const accountRead = useRef(0);
  const season = seasons[0] || null;
  const prices = useMemo(() => seasonTariffAmounts(tariffs, season?.id), [tariffs, season]);
  const familyEnrollments = enrollments.filter((row) => row.season_id === season?.id && row.status !== 'cancelada');
  const seasonView = season
    ? {
      ...COLONIA_SEASON_2026_2027,
      ...season,
      enrollmentOpensOn: season.enrollment_opens_on,
      enrollmentClosesOn: season.enrollment_closes_on,
      activitiesStartOn: season.activities_start_on,
      ageMin: season.age_min,
      ageMax: season.age_max,
      promotionPeriodicity: season.promotion_periodicity,
      name: season.name,
    }
    : COLONIA_SEASON_2026_2027;

  const portalKind = coloniaPortalMemberKind(member);
  const hero = useMemo(
    () => coloniaPortalHeroCopy(seasonView, tariffs),
    [seasonView, tariffs],
  );
  const plans = portalEnabledPlans(seasonView);
  const todayIso = todayISODateAR();

  const eligibleKids = useMemo(() => {
    return (household || []).filter((h) => {
      const birth = h.birthDate || h.birth_date;
      if (!birth) return true;
      const age = ageYearsOn(String(birth).slice(0,10), seasonView.activitiesStartOn);
      return age >= (seasonView.ageMin || 3) && age <= (seasonView.ageMax || 15);
    });
  }, [household, seasonView]);

  useEffect(() => {
    if (!isSupabaseConfigured || !member?.id) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const catalog = await repos.coloniaPortalCatalog();
        const seasonsRows = catalog.seasons;
        if (cancelled) return;
        setSeasons(seasonsRows || []);
        const sid = seasonsRows?.[0]?.id;
        const principal = String(member.memberId || member.member_number || '').replace(/\D/g, '');
        const householdPromise = principal && typeof repos.listHouseholdByPrincipal === 'function'
          ? repos.listHouseholdByPrincipal(principal).catch(() => householdProp || [])
          : Promise.resolve(householdProp || []);
        if (sid) {
          const [t, listed, house] = await Promise.all([
            (catalog.tariffs || []).filter((row) => row.season_id === sid),
            repos.coloniaListForMember(member.id),
            householdPromise,
          ]);
          if (cancelled) return;
          setTariffs(t || []);
          setEnrollments(listed?.enrollments || []);
          setHousehold(Array.isArray(house) ? house : []);
        } else {
          const house = await householdPromise;
          if (!cancelled) setHousehold(Array.isArray(house) ? house : []);
        }
      } catch (err) {
        if (!cancelled) setError(err?.message || 'No se pudo cargar Colonia.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [member?.id]);

  useEffect(() => {
    if (member) {
      setGuardian((g) => ({
        ...g,
        fullName: g.fullName || member.name || member.fullName || '',
        phone: g.phone || member.phone || '',
        email: g.email || member.email || '',
        documentNumber: g.documentNumber || member.documentNumber || '',
      }));
      setStudent((s) => ({
        ...s,
        memberKind: portalKind,
        memberNumber: portalKind === 'no_socio' ? '' : (s.memberNumber || ''),
        memberUuid: portalKind === 'no_socio' ? null : s.memberUuid,
      }));
    }
  }, [member, portalKind]);

  const wizardCheck = useMemo(
    () => validatePortalEnrollmentWizard({
      step,
      student,
      guardian,
      planKey,
      season: seasonView,
      todayIso,
      authorized: true,
      siblingCount: familyEnrollments.length + 1,
      memberKinds: [
        portalKind,
        ...familyEnrollments.map((row) => row.student?.member_kind || row.member_kind).filter(Boolean),
      ],
    }),
    [step, student, guardian, planKey, seasonView, todayIso, enrollments, portalKind],
  );

  const promoSize = planKey === 'promo_2' ? 2 : planKey === 'promo_3' ? 3 : 0;
  const quote = useMemo(() => {
    const due = quoteColoniaEnrollmentDue({
      planKey,
      memberKind: student.memberKind || 'socio',
      pupilCount: promoSize || 1,
      tariffs: prices,
      paidOn: todayIso,
      season: seasonView,
    });
    return {
      inscription: due.inscription,
      plan: due.planCapital,
      interest: due.interest,
      total: due.total,
    };
  }, [student.memberKind, planKey, todayIso, seasonView, prices, promoSize]);

  const tariffAvailable = prices.inscription != null && planAmountFor(prices, student.memberKind, planKey) != null;
  const portalMpAmount = Number(accountDetails?.quote?.amount) || 0;
  const home = useMemo(() => buildMemberColoniaHome(enrollments, prices), [enrollments, prices]);
  const { mine, dueTotal, paidTotal, nextLabel } = home;
  const statusParts = home.statusParts.map((part, index) => ({
    ...part,
    color: ['#e7a23a', '#1a7a8c', '#8ea197'][index],
  }));

  async function refreshList() {
    if (!member?.id) return;
    const listed = await repos.coloniaListForMember(member.id);
    setEnrollments(listed?.enrollments || []);
  }

  async function submitEnrollment() {
    if (!season?.id || !member?.id) return;
    const check = wizardCheck;
    if (!tariffAvailable) {
      setError('Falta la tarifa vigente de esta inscripción. Consultá en Administración.');
      return;
    }
    if (!check.ok) {
      setError(check.errors[0]?.message || 'Revisá el formulario.');
      return;
    }
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const idem = `portal:${member.id}:${check.identityKey}:${season.id}:${planKey}`;
      const payload = buildPortalEnrollmentPayload({
        seasonId: season.id,
        student,
        guardian,
        planKey,
        memberId: member.id,
        idempotencyKey: idem,
      });
      const res = await repos.coloniaSubmitPortalEnrollment(payload);
      setMsg(res?.duplicate
        ? 'Ya tenías esta solicitud. Mostramos el estado actual.'
        : 'Solicitud enviada. Administración la revisará (pendiente de validación).');
      await refreshList();
      setMode('home');
      setStep(1);
    } catch (err) {
      setError(err?.message || 'No se pudo enviar la solicitud.');
    } finally {
      setBusy(false);
    }
  }

  async function openAccount(enrollmentId) {
    const request = ++accountRead.current;
    setSelectedEnrollmentId(enrollmentId);
    setMode('account');
    setError('');
    setCharges([]);
    setPayments([]);
    setTransferRef('');
    setTransferAmount('');
    setAccountDetails(null);
    try {
      const details = await repos.coloniaCheckoutDetails(member.id, enrollmentId);
      if (request !== accountRead.current) return;
      setCharges(details.charges || []);
      setPayments(details.payments || []);
      setAccountDetails(details);
    } catch (err) {
      if (request === accountRead.current) setError(err?.message || 'No se pudo cargar la cuenta de Colonia.');
    }
  }

  async function reportTransfer() {
    if (!selectedEnrollmentId || !accountDetails?.quote) return;
    if (!transferRef.trim() || !(Number(transferAmount) > 0) || Number(transferAmount) >
        accountDetails.quote.amount) {
      setError('Revisá la referencia y el importe de la transferencia contra el importe disponible.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await repos.coloniaReportPortalTransfer({
        enrollmentId: selectedEnrollmentId,
        amount: Number(transferAmount),
        externalReference: transferRef,
        idempotencyKey: `tr:${selectedEnrollmentId}:${transferRef}`,
      });
      setMsg('Transferencia informada. Queda pendiente de verificación en administración.');
      setTransferRef('');
      setTransferAmount('');
      await openAccount(selectedEnrollmentId);
      await refreshList();
    } catch (err) {
      setError(err?.message || 'No se pudo informar la transferencia.');
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="fade-in account-view">
        <p role="status"><Loader2 className="spin" size={18} /> Cargando Colonia…</p>
      </div>
    );
  }

  return (
    <div className="fade-in account-view colonia-portal">
      <header className="account-header">
        <button type="button" className="btn btn-ghost" onClick={() => {
          if (mode !== 'home') {
            setMode('home');
            return;
          }
          setCurrentView?.('payments');
        }}
        >
          <ArrowLeft size={18} /> Volver
        </button>
        <h1>Colonia de Verano</h1>
      </header>

      {error ? <p className="alert alert-danger" role="alert">{error}</p> : null}
      {msg ? <p className="alert alert-ok" role="status">{msg}</p> : null}

      {mode === 'home' ? (
        <>
          <header className="colonia-hero-band">
            <div className="colonia-hero-copy">
              <p className="colonia-kicker">{portalKind === 'no_socio' ? 'Colonia · no socio' : 'Tu Colonia'}</p>
              <h2 className="serif-font">{hero.title}</h2>
              <p>{hero.schedule} {hero.ages}</p>
              <p>{hero.enrollmentWindow}</p>
            </div>
            <div className="colonia-wrist" aria-label="Horario">
              <span>09:00</span>
              <i aria-hidden="true" />
              <span>13:00</span>
              <small>lun a vie</small>
            </div>
          </header>

          <div className="colonia-report-board">
            <article className="colonia-money is-due">
              <span>Te falta</span>
              <strong>{money(dueTotal)}</strong>
            </article>
            <article className="colonia-money is-paid">
              <span>Ya pagaste</span>
              <strong>{money(paidTotal)}</strong>
            </article>
            <article className="colonia-chart-card">
              <h4>Tus inscripciones</h4>
              <PortalDonut parts={statusParts} total={enrollments.length} />
            </article>
            <article className="colonia-chart-card">
              <h4>El mes que viene</h4>
              <p className="colonia-next-month">{nextLabel}</p>
              <ul className="colonia-next-list">
                {mine.filter((item) => item.nextAmount > 0).map((item) => (
                  <li key={item.row.id}>
                    <span>{item.row.student_name}</span>
                    <b>{money(item.nextAmount)}</b>
                  </li>
                ))}
                {!mine.some((item) => item.nextAmount > 0) ? (
                  <li className="muted">No hay una cuota mensual próxima. Si falta saldo, está en «Te falta».</li>
                ) : null}
              </ul>
            </article>
          </div>

          <section className="colonia-panel">
            <h3>Grupo familiar</h3>
            {!household.length ? (
              <p className="muted">No encontramos integrantes del grupo. Podés cargar al alumno al inscribir.</p>
            ) : (
              <ul className="colonia-kid-grid">
                {household.map((person) => {
                  const badge = coloniaBadgeForHouseholdMember(person, enrollments, seasonView);
                  return (
                    <li key={person.id || person.memberId}>
                      <strong>{person.name || person.full_name}</strong>
                      <span>Nº {person.memberId || '—'}</span>
                      <em className={`is-${badge.tone}`}>{badge.label}</em>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="colonia-panel">
            <h3>Mis inscripciones</h3>
            {!enrollments.length ? (
              <p className="muted">Todavía no hay solicitudes de Colonia a tu nombre.</p>
            ) : (
              <ul className="colonia-enroll-list">
                {mine.map(({ row, bal, nextAmount }) => (
                  <li key={row.id}>
                    <div>
                      <strong>{row.student_name}</strong>
                      <div className="muted">
                        {coloniaStatusLabel(row.status)} · {row.plan_key} · {bal.balance<0?'Saldo a favor':'Saldo'} {money(Math.abs(bal.balance))}
                        {nextAmount > 0 ? ` · ${nextLabel} ${money(nextAmount)}` : ''}
                      </div>
                    </div>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => openAccount(row.id)}>
                      <Wallet size={14} /> Cuenta
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                setMode('enroll');
                setStep(1);
                setError('');
              }}
            >
              <Baby size={16} /> Inscribir hijo
            </button>
          </section>

          <section className="colonia-pay-pills" aria-label="Medios de pago">
            <span>Efectivo</span>
            <span>Transferencia</span>
            <span>Pago POS</span>
            <span>Débito</span>
            <span>{COLONIA_MP_ENABLED ? 'Mercado Pago' : 'Mercado Pago pronto'}</span>
          </section>
        </>
      ) : null}

      {mode === 'enroll' ? (
        <section className="colonia-wizard">
          <p className="muted">Paso {step} de {STEPS.length}: {STEPS[step - 1]}</p>

          {step === 1 ? (
            <div>
              <label>Integrantes elegibles del grupo familiar</label>
              <select
                value={student.memberUuid || ''}
                onChange={(e) => {
                  const id = e.target.value;
                  const kid = eligibleKids.find((k) => String(k.id) === id);
                  if (!kid) {
                    setStudent({ ...EMPTY_STUDENT, memberKind: portalKind });
                    return;
                  }
                  setStudent({
                    fullName: kid.name || kid.full_name || '',
                    documentNumber: kid.documentNumber || '',
                    birthDate: (kid.birthDate || kid.birth_date || '').slice(0, 10),
                    memberKind: portalKind,
                    memberNumber: portalKind === 'no_socio'
                      ? ''
                      : String(kid.memberId || '').replace(/\D/g, ''),
                    memberUuid: portalKind === 'no_socio' ? null : kid.id,
                    shirtSize: '',
                  });
                }}
              >
                <option value="">Elegí un integrante…</option>
                {eligibleKids.map((k) => (
                  <option key={k.id || k.memberId} value={k.id}>{k.name || k.full_name}</option>
                ))}
              </select>
              <p className="muted">
                Si el niño no figura en el grupo, podés cargarlo abajo. No modifica el padrón social;
                Administración verificará el vínculo.
              </p>
              <label>Nombre completo</label>
              <input
                value={student.fullName}
                onChange={(e) => setStudent({ ...student, fullName: e.target.value, memberUuid: null })}
              />
            </div>
          ) : null}

          {step === 2 ? (
            <div>
              <label>Fecha de nacimiento</label>
              <input type="date" value={student.birthDate} onChange={(e) => setStudent({ ...student, birthDate: e.target.value })} />
              <label>Documento</label>
              <input value={student.documentNumber} onChange={(e) => setStudent({ ...student, documentNumber: e.target.value })} />
              {portalKind === 'no_socio' ? (
                <p className="muted">La inscripción sale con la tarifa de no socio.</p>
              ) : (
                <>
                  <label>Nº de socio (si aplica)</label>
                  <input value={student.memberNumber} onChange={(e) => setStudent({ ...student, memberNumber: e.target.value })} />
                </>
              )}
            </div>
          ) : null}

          {step === 3 ? (
            <div>
              <label>Responsable legal</label>
              <input value={guardian.fullName} onChange={(e) => setGuardian({ ...guardian, fullName: e.target.value })} />
              <label>Parentesco</label>
              <input value={guardian.relationship} onChange={(e) => setGuardian({ ...guardian, relationship: e.target.value })} />
              <label>Teléfono</label>
              <input value={guardian.phone} onChange={(e) => setGuardian({ ...guardian, phone: e.target.value })} />
              <label>Email</label>
              <input value={guardian.email} onChange={(e) => setGuardian({ ...guardian, email: e.target.value })} />
            </div>
          ) : null}

          {step === 4 ? (
            <div>
              <label>Contacto de emergencia</label>
              <textarea
                value={guardian.emergencyContact}
                onChange={(e) => setGuardian({ ...guardian, emergencyContact: e.target.value })}
                rows={3}
              />
            </div>
          ) : null}

          {step === 5 ? (
            <div>
              <label>Personas autorizadas a retirarlo</label>
              <textarea
                value={guardian.authorizedPickup}
                onChange={(e) => setGuardian({ ...guardian, authorizedPickup: e.target.value })}
                rows={3}
              />
            </div>
          ) : null}

          {step === 6 ? (
            <div>
              <label>Talle de remera</label>
              <select value={student.shirtSize} onChange={(e) => setStudent({ ...student, shirtSize: e.target.value })}>
                <option value="">Elegí…</option>
                {['4', '6', '8', '10', '12', '14', '16', 'S', 'M', 'L'].map((t) => (
                  <option key={t} value={t}>{t}</option>
                ))}
              </select>
            </div>
          ) : null}

          {step === 7 ? (
            <div>
              <p>La actividad incluye natación y recreación. Excursiones y campamentos requieren autorización específica posterior (no se dan por otorgadas con este formulario).</p>
            </div>
          ) : null}

          {step === 8 ? (
            <div>
              <label>Modalidad comercial</label>
              <select value={planKey} onChange={(e) => setPlanKey(e.target.value)}>
                {plans.map((p) => (
                  <option key={p} value={p}>{coloniaPlanLabel(p)}</option>
                ))}
              </select>
              {planKey === 'promo_2' || planKey === 'promo_3' ? (
                <p className="muted">
                  {seasonView?.promotionPeriodicity === 'monthly'
                    ? 'La promoción se cobra mes a mes.'
                    : seasonView?.promotionPeriodicity === 'season'
                      ? 'La promoción es de temporada completa.'
                      : 'La periodicidad de la promoción la confirma Administración.'}
                </p>
              ) : null}
            </div>
          ) : null}

          {step >= 9 && !tariffAvailable && <p role="alert">Falta la tarifa vigente. Consultá en Administración.</p>}
          {step === 9 && tariffAvailable ? (
            <div>
              <p>{planKey === 'hermano_4' ? `Solo inscripción: ${money(quote.inscription)}` : `Inscripción: ${money(quote.inscription)}`}</p>
              {planKey === 'hermano_4' ? <p>Sin cuota ni temporada.</p> : <p>Plan ({planKey}): {money(quote.plan)}</p>}
              {quote.interest > 0 ? <p>Interés 15 % (desde diciembre, cuota después del 10): {money(quote.interest)}</p> : null}
              <p><strong>{promoSize ? `Total familiar para ${promoSize} hermanos, con inscripciones` : 'Total orientativo'}: {money(quote.total)}</strong></p>
              <p className="muted">
                {portalKind === 'no_socio'
                  ? 'Tarifa de no socio. Los cargos definitivos los confirma Administración.'
                  : 'Los cargos definitivos los confirma Administración. No afecta tu cuota social.'}
              </p>
            </div>
          ) : null}

          {step === 10 ? (
            <div>
              <p>Alumno: <strong>{student.fullName}</strong></p>
              <p>Responsable: <strong>{guardian.fullName}</strong></p>
              <p>Plan: <strong>{planKey}</strong>{tariffAvailable && ` · ${money(quote.total)}${promoSize ? ' por todo el grupo, con inscripciones' : ''}`}</p>
              {!wizardCheck.ok ? (
                <ul className="alert alert-danger">
                  {wizardCheck.errors.map((e) => <li key={e.code}>{e.message}</li>)}
                </ul>
              ) : (
                <p className="muted">Al confirmar, la solicitud queda pendiente de validación.</p>
              )}
            </div>
          ) : null}

          <div className="colonia-wizard-nav">
            {step > 1 ? (
              <button type="button" className="btn btn-secondary" onClick={() => setStep((s) => s - 1)}>Atrás</button>
            ) : null}
            {step < 10 ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={!wizardCheck.ok && step >= 3}
                onClick={() => setStep((s) => s + 1)}
              >
                Siguiente <ChevronRight size={14} />
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !wizardCheck.ok || !tariffAvailable}
                onClick={submitEnrollment}
              >
                {busy ? <Loader2 className="spin" size={14} /> : <CheckCircle2 size={14} />}
                {' '}
                Enviar solicitud
              </button>
            )}
          </div>
        </section>
      ) : null}

      {mode === 'account' ? (
        <section className="colonia-panel">
          <h3>Tu cuenta de Colonia</h3>
          <p className="muted">Independiente de la cuota social. Los saldos no se compensan entre sí.</p>
           {accountDetails?.held && <p role="status">Mercado Pago recibió el pago. Administración está conciliando esta inscripción.</p>}
          {!accountDetails && !error && <p role="status">Cargando cuenta de Colonia…</p>}
          <h4>Cargos</h4>
          <ul>
            {charges.map((c) => (
              <li key={c.id}>{c.concept} · {money(c.amount)} · {c.status}</li>
            ))}
            {accountDetails && !charges.length ? <li className="muted">Sin cargos aún</li> : null}
          </ul>
          <h4>Pagos</h4>
          <ul>
            {payments.map((p) => (
              <li key={p.id}>{p.method} · {money(p.amount)} · {p.status}</li>
            ))}
            {accountDetails && !payments.length ? <li className="muted">Sin pagos</li> : null}
          </ul>
          {COLONIA_MP_ENABLED && portalMpAmount > 0 ? (
            <MercadoPagoCheckout
              kind="colonia"
              amount={portalMpAmount}
              enrollmentId={selectedEnrollmentId}
              memberNumber={member?.memberId || member?.member_number || ''}
              concept="Colonia de Verano"
              label={`Pagar ${money(portalMpAmount)} con Mercado Pago`}
              onApproved={() => { void openAccount(selectedEnrollmentId); void refreshList(); }}
            />
          ) : null}
          {COLONIA_MP_ENABLED && portalMpAmount > 0 && <ColoniaAccountCheckout
            key={selectedEnrollmentId} member={member} enrollmentId={selectedEnrollmentId} coloniaAmount={portalMpAmount}
            onApproved={() => { void openAccount(selectedEnrollmentId); void refreshList(); }} />}
          <h4>Informar transferencia</h4>
          <input placeholder="Referencia / Nº operación" value={transferRef} onChange={(e) => setTransferRef(e.target.value)} />
          <input placeholder="Importe" value={transferAmount} onChange={(e) => setTransferAmount(e.target.value)} />
          <button type="button" className="btn btn-secondary" disabled={busy || !portalMpAmount} onClick={reportTransfer}>
            Enviar aviso (queda pendiente)
          </button>
        </section>
      ) : null}
    </div>
  );
}
