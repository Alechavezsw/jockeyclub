import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, Search, Sparkles, User } from 'lucide-react';
import {
  HOUSEHOLD_ISSUE_LABELS,
  HOUSEHOLD_REVIEW_PAGE_SIZE,
  householdIssueAsk,
  householdReviewAsk,
  householdReviewPage,
  scanPadronHouseholdIssues,
  summarizeHouseholdIssues,
} from '../../domain/members/householdIntegrity';
import { openJevFloat } from './jevFloatBus';

/**
 * Revisión administrativa de vínculos y fichas incompletas.
 * Solo lectura: no reasigna familiares ni corrige el padrón sola.
 */
export default function HouseholdIntegrityPanel({
  embedded = false,
  members = [],
  loading = false,
  refreshing = false,
  error = '',
  complete = false,
  onOpenProfile,
}) {
  const issues = useMemo(() => scanPadronHouseholdIssues(members), [members]);
  const summary = summarizeHouseholdIssues(issues);
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [summary.total, summary.errors]);
  const sheet = householdReviewPage(issues, page, HOUSEHOLD_REVIEW_PAGE_SIZE);

  const askGemini = () => {
    openJevFloat(householdReviewAsk(issues));
  };

  return (
    <section
      className={`household-integrity-panel${embedded ? ' is-embedded' : ''}`}
      aria-label="Revisión de grupos familiares y fichas"
    >
      <header className="household-integrity-head">
        <div>
          <p className="household-integrity-kicker">Solo lectura · sin reasignación automática</p>
          <h3 className="serif-font">Revisión de vínculos y fichas</h3>
          <p className="household-integrity-lead">
            Revisa activos e inactivos: integrante sin titular, titular que no está operativo,
            categoría de integrante sin vínculo, un familiar que apunta a otro familiar,
            DNI repetidos y ficha sin documento o mail.
            Abrí la ficha y corregí a mano con evidencia.
          </p>
        </div>
        <div className="household-integrity-summary" aria-live="polite">
          <span><b className="tabular-nums">{summary.errors}</b> graves</span>
          <span><b className="tabular-nums">{summary.warnings}</b> avisos</span>
          <span><b className="tabular-nums">{summary.total}</b> en total</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={askGemini}
            disabled={loading}
          >
            <Sparkles size={14} aria-hidden /> Que JEV busque mejor
          </button>
        </div>
      </header>

      {loading ? (
        <p className="household-integrity-empty" role="status">
          <Search size={16} aria-hidden />
          Leyendo el padrón.
        </p>
      ) : error && !issues.length ? (
        <p className="household-integrity-empty" role="alert">
          <AlertTriangle size={16} aria-hidden />
          {error}
        </p>
      ) : !issues.length ? (
        <p className="household-integrity-empty" role="status">
          <Search size={16} aria-hidden />
          {complete
            ? 'Sin inconsistencias en el padrón.'
            : 'Sin inconsistencias en el padrón de esta sesión.'}
        </p>
      ) : (
        <>
          {refreshing ? (
            <p className="household-integrity-empty" role="status">
              Sumando las fichas que todavía no estaban en pantalla.
            </p>
          ) : null}
          <ul className="household-integrity-list">
            {sheet.rows.map((issue) => {
              const label = HOUSEHOLD_ISSUE_LABELS[issue.code] || issue.code;
              const canOpen = Boolean(onOpenProfile && issue.memberId);
              const grave = issue.severity === 'error';
              return (
                <li
                  key={`${issue.code}-${issue.memberId}-${issue.documentNumber || ''}-${issue.principalNumber || ''}`}
                  className={`household-integrity-item is-${issue.severity || 'warn'}`}
                >
                  <AlertTriangle size={15} aria-hidden />
                  <div>
                    <strong>{label}</strong>
                    <p>{issue.message}</p>
                    {issue.memberName ? (
                      <span className="household-integrity-meta">{issue.memberName}</span>
                    ) : null}
                  </div>
                  <div className="household-integrity-actions">
                  {grave ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => openJevFloat(householdIssueAsk(issue))}
                    >
                      <Sparkles size={13} aria-hidden /> Que JEV busque
                    </button>
                  ) : null}
                  {canOpen ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => onOpenProfile(issue.memberId)}
                    >
                      <User size={13} aria-hidden /> Ficha
                    </button>
                  ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          {sheet.pages > 1 ? (
            <div className="household-integrity-pager">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={sheet.page <= 1}
                aria-label="Hoja anterior"
                onClick={() => setPage((current) => Math.max(1, current - 1))}
              >
                <ChevronLeft size={16} aria-hidden />
              </button>
              <span className="tabular-nums">
                Hoja {sheet.page} / {sheet.pages}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={sheet.page >= sheet.pages}
                aria-label="Hoja siguiente"
                onClick={() => setPage((current) => Math.min(sheet.pages, current + 1))}
              >
                <ChevronRight size={16} aria-hidden />
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
