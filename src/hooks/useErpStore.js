import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured } from '../lib/supabase';
import { todayISODateAR, todayAR } from '../lib/arDate';
import * as repos from '../data/repos';
import { DEFAULT_CHART_OF_ACCOUNTS, resolveAccountId } from '../domain/accounting/chartOfAccounts';
import {
  DEFAULT_CASH_REGISTERS,
  ensureOpenCashSession,
  refuseCashSessionClose,
  buildCashMovementEntry,
  buildCashTransferEntry,
  getOpenSession,
  pickGeneralCashRegister,
} from '../domain/accounting/cash';
import { loadSnapshots, subscribeSnapshots } from '../data/snapshots';
import { isPoolDayCashOpen } from '../domain/pool/poolAccess';
import { cashMovementsSeed, cashSeed, chequesSeed, mergeAccessinCashMovements } from '../domain/accounting/cashLedger';
import { cobranzasSeed } from '../domain/accounting/cobranzas';
import { seedDiscounts } from '../domain/accounting/discountsSeed';
import { suppliersSeed } from '../domain/accounting/suppliersSeed';
import { supplierPaymentsSeed } from '../domain/accounting/supplierPaymentsReport';
import {
  applyBankAccountEntry,
  applySnapshotBankBalances,
  bankAccountsSeed,
  resolveBankAccounts,
  softDeleteBankAccount,
  upsertBankAccount,
} from '../domain/accounting/bankAccounts';
import {
  cancelInterestRun as cancelInterestRunDomain,
  softDeleteInterestGenerator,
  upsertInterestGenerator,
} from '../domain/accounting/interestGenerators';
import {
  resolveDiscounts,
  softDeleteDiscount,
  upsertDiscount,
} from '../domain/accounting/discounts';
import { setRuntimeDiscountRules } from '../domain/accounting/discountApplication';
import {
  resolveFeeExpenses,
  softDeleteFeeExpense,
  upsertFeeExpense,
} from '../domain/accounting/feeExpenses';
import {
  aggregateFeeChargeDeltas,
  applyFeeChargeDeltasToMembers,
  autoLiquidateFeePeriodOnMonthStart,
  feePeriodNeedsClosure,
  findFeePeriodForMonth,
  periodLabel,
  promotePendingFeePeriods,
  refreshFeePeriodWithDiscounts,
  reopenFeePeriod,
  resolveFeePeriods,
} from '../domain/accounting/feeBilling';
import { liquidationFromPeriod } from '../domain/accounting/feePeriodLiquidation';
import {
  createFeeChartAccount,
  ledgerLinesFromCharges,
  periodLedgerLines,
  periodMonthKey,
  resolveFeeChartAccounts,
  softDeleteFeeChartAccount,
  upsertFeeChartAccount,
} from '../domain/accounting/feeChartAccounts';
import {
  softDeleteAccountEntry,
  upsertAccountEntry,
} from '../domain/accounting/accountEntries';
import { prependAccountingReport } from '../domain/accounting/accountingReports';
import {
  createExpenseDraft,
  approveExpense,
  rejectExpense,
  payExpense,
} from '../domain/accounting/expenses';
import { setSupplierStatus } from '../domain/accounting/suppliers';
import { matchSupplierByName } from '../domain/accounting/supplierPaymentImport';
import { retencionesSeed } from '../domain/accounting/retenciones';
import { memberPaymentOrderDeleteEffect } from '../domain/accounting/memberPaymentOrders';
import {
  DEFAULT_UNIDENTIFIED_COLLECTIONS,
  DEFAULT_GALICIA_DEBITS,
  DEFAULT_FIXED_EXPENSES,
  DEFAULT_FIXED_DISCOUNTS,
  DEFAULT_PAYMENT_ORDERS,
  withoutDemoTreasuryRows,
  buildUnidentifiedMatchEntry,
  buildGaliciaSettledEntry,
  buildPaymentOrderPaidEntry,
} from '../domain/accounting/treasury';
import {
  DEFAULT_ALERTS,
  createAlert,
  syncZondaAlert,
  acknowledgeAlert,
  mergeAlertAcknowledgements,
} from '../domain/alerts/alerts';
import {
  DEFAULT_CLUB_EVENTS,
  withoutDemoEventData,
  createClubEvent,
  registerForEvent,
  enableMemberEventAccess,
  enableGuestEventAccess,
  revokeEventRegistration as revokeEventRegistrationDomain,
  countRegistrations,
} from '../domain/events/clubEvents';
import {
  validateZonesDraft,
  zonesForSave,
} from '../domain/events/fiestaZones';
import { createLocalTicketSale, evaluateTicketSale } from '../domain/events/fiestaTables';
import {
  DEFAULT_CONCESSIONS,
  DEFAULT_CANON_PAYMENTS,
  defaultChecklist,
  upsertConcession as upsertConcessionDomain,
  renewConcession,
  createCanonPayment,
  buildCanonJournalEntry,
  setChecklistItem,
  addConcessionDocument,
  removeConcessionDocument,
  syncConcessionAlerts,
  clubConcessionSeedsToPersist,
  ensureClubConcessions,
  sanitizeConcessionsList,
} from '../domain/concessions/concessions';
import { buildPostedEntry, normalizeLines } from '../domain/accounting/journal';
import {
  DEFAULT_FISCAL_PROFILE,
  compraFromExpense,
  ensureTaxAccounts,
  journalForComprobante,
  journalForLiquidacion,
  journalForTaxPayment,
} from '../domain/accounting/impuestos';
import { journalForOtherIncome } from '../domain/accounting/otherIncomes';

const cloud = () => isSupabaseConfigured;

/** En cloud, el ERP no lee ni escribe negocio en localStorage (regla absoluta → Supabase). */
function load(key, fallback) {
  if (cloud()) return Array.isArray(fallback) ? [] : (fallback ?? null);
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function persist(key, value) {
  if (cloud()) return;
  localStorage.setItem(key, JSON.stringify(value));
}

/** Keys de UX de dispositivo que sí pueden quedar en el browser. */
const LOCAL_UX_KEYS = new Set([
  'jockey-theme',
  'jockey-alert-acks',
  'jockey-notif-dismissed-v2',
  'jockey-saved-news',
  'padronFold:v1',
]);

function clearStaleBusinessLocalCache() {
  if (!cloud() || typeof localStorage === 'undefined') return;
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (LOCAL_UX_KEYS.has(key)) continue;
      if (key.startsWith('sb-') || key.includes('supabase')) continue;
      if (key.startsWith('jockey-read-messages:')) continue;
      if (key.startsWith('jockey-')) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch {
    /* private mode / quota */
  }
}

const ALERT_ACKS_KEY = 'jockey-alert-acks';
const PROFILE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function loadAlertAcks() {
  try {
    const raw = localStorage.getItem(ALERT_ACKS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function persistAlertAcks(value) {
  try {
    localStorage.setItem(ALERT_ACKS_KEY, JSON.stringify(value));
  } catch {
    /* quota / private mode */
  }
}

function migrateJournalEntries(entries, chart) {
  return entries.map((entry) => {
    if (entry.lines?.[0]?.accountId) {
      return { status: entry.status || 'posted', ...entry };
    }
    return {
      ...entry,
      status: entry.status || 'posted',
      concept: entry.concept || entry.description,
      lines: normalizeLines(entry.lines || [], chart),
    };
  });
}

/**
 * Snapshots de LILA/Accessin que el store usa de respaldo cuando la base (o localStorage)
 * no trae datos. No viajan en el build: se piden después del login al registro de
 * data/snapshots, y las políticas del bucket deciden si la sesión puede leerlos.
 */
const ERP_SNAPSHOTS = [
  'accessinBankAccounts',
  'accessinBonificaciones',
  'accessinCashMovements',
  'accessinCashSnapshot',
  'accessinCheques',
  'accessinCobranzas',
  'accessinRetenciones',
  'accessinSupplierPayments',
  'accessinSuppliers',
];

const DEFAULT_CASH_REGISTER_IDS = new Set(DEFAULT_CASH_REGISTERS.map((r) => r.id));

/** Cajas de demo, o ninguna. Las cajas reales de la base no se pisan con el corte de Lila. */
function isFallbackCashRegisters(list) {
  if (!Array.isArray(list) || !list.length) return true;
  return list.every((r) => DEFAULT_CASH_REGISTER_IDS.has(r?.id));
}

export default function useErpStore({
  setJournalEntries,
  isZondaActive,
  userId,
  canLoadSeeds = false,
}) {
  const [chartOfAccounts, setChartOfAccounts] = useState(() =>
    load('jockey-chart-of-accounts', DEFAULT_CHART_OF_ACCOUNTS)
  );
  // Los respaldos de snapshots arrancan vacíos: los completa el efecto que los pide.
  const [cashRegisters, setCashRegisters] = useState(() => {
    const loaded = load('jockey-cash-registers-v2', null);
    if (Array.isArray(loaded) && loaded.length >= 3) return loaded;
    const seed = cashSeed().ACCESSIN_CASH_REGISTERS;
    return seed.length ? seed : DEFAULT_CASH_REGISTERS;
  });
  const [cashSessions, setCashSessions] = useState(() => load('jockey-cash-sessions', []));
  /** null = todavía no se consultó. En la nube lo responde la base (is_pool_day_cash_open). */
  const [cloudPoolDayCashOpen, setCloudPoolDayCashOpen] = useState(null);
  const [cashMovements, setCashMovements] = useState(() => load('jockey-cash-movements', []));
  const [accessinCashMovements, setAccessinCashMovements] = useState(() => {
    const loaded = load('jockey-accessin-cash-movements-v1', null);
    if (Array.isArray(loaded) && loaded.length >= 500) return loaded;
    return cashMovementsSeed().ACCESSIN_CASH_MOVEMENTS;
  });
  const [accessinCheques, setAccessinCheques] = useState(() => {
    const loaded = load('jockey-accessin-cheques-v1', null);
    if (Array.isArray(loaded)) return loaded;
    return chequesSeed().ACCESSIN_CHEQUES;
  });
  const [accessinCobranzas, setAccessinCobranzas] = useState(() => {
    const loaded = load('jockey-accessin-cobranzas-v1', null);
    if (Array.isArray(loaded) && loaded.length >= 200) return loaded;
    return cobranzasSeed().ACCESSIN_COBRANZAS;
  });
  const [accessinSupplierPayments, setAccessinSupplierPayments] = useState(() => {
    const loaded = load('jockey-accessin-supplier-payments-v1', null);
    if (Array.isArray(loaded)) return loaded;
    return supplierPaymentsSeed().ACCESSIN_SUPPLIER_PAYMENTS;
  });
  const [accessinBankAccounts, setAccessinBankAccounts] = useState(() =>
    resolveBankAccounts(load('jockey-accessin-bank-accounts-v1', null))
  );
  const [interestGenerators, setInterestGenerators] = useState(() =>
    load('jockey-interest-generators-v1', [])
  );
  const [interestRuns, setInterestRuns] = useState(() =>
    load('jockey-interest-runs-v1', [])
  );
  const [discounts, setDiscounts] = useState(() =>
    resolveDiscounts(load('jockey-discounts-v1', null))
  );

  const [feeExpenses, setFeeExpenses] = useState(() =>
    resolveFeeExpenses(load('jockey-fee-expenses-v1', null))
  );
  // En cloud el padrón de períodos vive en fee_period_closures (Supabase), no en localStorage.
  const [feePeriods, setFeePeriods] = useState(() => resolveFeePeriods(cloud() ? null : (
    load('jockey-fee-periods-v2', null) || load('jockey-fee-periods-v1', null)
  )));
  const [feePeriodsReady, setFeePeriodsReady] = useState(() => !cloud());
  const [memberCollectionImports, setMemberCollectionImports] = useState(() =>
    load('jockey-member-collection-imports-v1', [])
  );
  const [feeChartAccounts, setFeeChartAccounts] = useState(() =>
    resolveFeeChartAccounts(load('jockey-fee-chart-accounts-v1', null))
  );
  const [memberAccountEntries, setMemberAccountEntries] = useState(() =>
    load('jockey-member-account-entries-v1', [])
  );
  const [accountingReports, setAccountingReports] = useState(() =>
    load('jockey-accounting-reports-v1', [])
  );
  const [expenses, setExpenses] = useState(() => load('jockey-expenses', []));
  const [suppliers, setSuppliers] = useState(() => {
    if (cloud()) return [];
    const loaded = load('jockey-suppliers-v3', null);
    if (Array.isArray(loaded) && loaded.length >= 50) return loaded;
    return suppliersSeed().ACCESSIN_SUPPLIERS;
  });
  const [retenciones, setRetenciones] = useState(() =>
    load('jockey-retenciones-v1', retencionesSeed().ACCESSIN_RETENCIONES)
  );
  const [fiscalDocuments, setFiscalDocuments] = useState(() =>
    load('jockey-fiscal-documents-v1', [])
  );
  const [supplierPaymentImports, setSupplierPaymentImports] = useState(() =>
    load('jockey-supplier-payment-imports-v1', [])
  );
  const [expenseImports, setExpenseImports] = useState(() => load('jockey-expense-imports-v1', []));
  const [supplierEntries, setSupplierEntries] = useState(() => load('jockey-supplier-entries-v1', []));
  const [otherIncomes, setOtherIncomes] = useState(() => load('jockey-other-incomes-v1', []));
  const [unidentifiedCollections, setUnidentifiedCollections] = useState(() =>
    withoutDemoTreasuryRows(load('jockey-unidentified-collections', DEFAULT_UNIDENTIFIED_COLLECTIONS))
  );
  const [galiciaDebits, setGaliciaDebits] = useState(() =>
    withoutDemoTreasuryRows(load('jockey-galicia-debits', DEFAULT_GALICIA_DEBITS))
  );
  const [fixedExpenses, setFixedExpenses] = useState(() =>
    withoutDemoTreasuryRows(load('jockey-fixed-expenses', DEFAULT_FIXED_EXPENSES))
  );
  const [fixedDiscounts, setFixedDiscounts] = useState(() =>
    withoutDemoTreasuryRows(load('jockey-fixed-discounts', DEFAULT_FIXED_DISCOUNTS))
  );
  const [paymentOrders, setPaymentOrders] = useState(() =>
    withoutDemoTreasuryRows(load('jockey-payment-orders', DEFAULT_PAYMENT_ORDERS))
  );
  const [alerts, setAlerts] = useState(() => load('jockey-alerts', DEFAULT_ALERTS));
  const [alertAcks, setAlertAcks] = useState(() => loadAlertAcks());
  const [clubEvents, setClubEvents] = useState(() => {
    const loaded = load('jockey-club-events', DEFAULT_CLUB_EVENTS);
    return withoutDemoEventData(loaded, []).events;
  });
  const [eventRegistrations, setEventRegistrations] = useState(() => {
    const loaded = load('jockey-event-registrations', []);
    return withoutDemoEventData([], loaded).registrations;
  });
  const [concessions, setConcessions] = useState(() => {
    if (cloud()) return [];
    const loaded = load('jockey-concessions', null);
    if (!loaded) return DEFAULT_CONCESSIONS;
    const merged = loaded.map((c) => {
      const seed = DEFAULT_CONCESSIONS.find((d) => d.id === c.id)
        || DEFAULT_CONCESSIONS.find((d) => String(d.name).toLowerCase() === String(c.name || '').toLowerCase());
      return {
        ...(seed || {}),
        ...c,
        checklist: c.checklist || seed?.checklist || defaultChecklist(),
        documents: c.documents?.length ? c.documents : (seed?.documents || []),
        renewalHistory: c.renewalHistory || seed?.renewalHistory || [],
        spaceId: c.spaceId || seed?.spaceId || '',
        portalCode: c.portalCode || seed?.portalCode || '',
      };
    });
    return ensureClubConcessions(merged);
  });
  const concessionsRef = useRef(concessions);
  useEffect(() => {
    concessionsRef.current = concessions;
  }, [concessions]);
  const [canonPayments, setCanonPayments] = useState(() =>
    load('jockey-canon-payments', DEFAULT_CANON_PAYMENTS)
  );

  // Respaldos LILA: diferidos al idle para no competir con el bootstrap del panel
  // (padrón + tablas ERP). Solo rellenan huecos que la base/localStorage no trajeron.
  useEffect(() => {
    if (!canLoadSeeds) return undefined;
    let cancelled = false;
    const applyCashCut = () => {
      const movements = cashMovementsSeed().ACCESSIN_CASH_MOVEMENTS;
      const recent = cashSeed().ACCESSIN_CASH_SNAPSHOT?.recentMovements || [];
      if (!movements.length && !recent.length) return;
      setAccessinCashMovements((cur) => {
        const next = mergeAccessinCashMovements(
          mergeAccessinCashMovements(cur, movements),
          recent,
        );
        // El corte remoto/seed completo siempre gana a un array local a medias.
        if (next.length < (cur?.length || 0)) return cur;
        return next.length === (cur?.length || 0) ? cur : next;
      });
    };
    const applySeeds = () => {
      if (cancelled) return;
      void loadSnapshots(ERP_SNAPSHOTS).then(() => {
        if (cancelled) return;
        const registers = cashSeed().ACCESSIN_CASH_REGISTERS;
        if (registers.length) {
          setCashRegisters((cur) => (isFallbackCashRegisters(cur) ? registers : cur));
        }
        applyCashCut();
        const cheques = chequesSeed().ACCESSIN_CHEQUES;
        if (cheques.length) setAccessinCheques((cur) => (cur?.length ? cur : cheques));
        const cobranzas = cobranzasSeed().ACCESSIN_COBRANZAS;
        if (cobranzas.length) setAccessinCobranzas((cur) => (cur?.length >= 200 ? cur : cobranzas));
        const payments = supplierPaymentsSeed().ACCESSIN_SUPPLIER_PAYMENTS;
        if (payments.length) setAccessinSupplierPayments((cur) => (cur?.length ? cur : payments));
        const banks = bankAccountsSeed().ACCESSIN_BANK_ACCOUNTS;
        if (banks.length) setAccessinBankAccounts((cur) => applySnapshotBankBalances(cur, banks));
        const retencionesList = retencionesSeed().ACCESSIN_RETENCIONES;
        if (retencionesList.length) setRetenciones((cur) => (cur?.length ? cur : retencionesList));
        const suppliersList = suppliersSeed().ACCESSIN_SUPPLIERS;
        if (suppliersList.length) setSuppliers((cur) => (cur?.length >= 50 ? cur : suppliersList));
        setDiscounts((cur) => resolveDiscounts(cur?.length ? cur : null, seedDiscounts()));
        void repos.listDiscountRules().then((rows) => {
          if (cancelled || !Array.isArray(rows) || !rows.length) return;
          setDiscounts(rows);
        }).catch(() => {});
      });
    };
    let idleId = 0;
    let timeoutId = 0;
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(applySeeds, { timeout: 2500 });
    } else {
      timeoutId = window.setTimeout(applySeeds, 1800);
    }
    // Si el corte de caja termina después del idle, igual lo sumamos al libro.
    const unsub = subscribeSnapshots(() => {
      if (!cancelled) applyCashCut();
    });
    return () => {
      cancelled = true;
      unsub();
      if (idleId && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId) window.clearTimeout(timeoutId);
    };
  }, [canLoadSeeds]);

  const applyErpHydration = useCallback((erp) => {
    if (!erp) return;
    if (Array.isArray(erp.chartOfAccounts)) setChartOfAccounts(erp.chartOfAccounts);
    // Sin datos en la base se usa el snapshot si ya cargó; si todavía no, lo completa el
    // efecto de los respaldos.
    if (Array.isArray(erp.cashRegisters) && erp.cashRegisters.length) {
      setCashRegisters(erp.cashRegisters);
    } else {
      const seedRegisters = cashSeed().ACCESSIN_CASH_REGISTERS;
      if (seedRegisters.length) setCashRegisters(seedRegisters);
    }
    if (Array.isArray(erp.cashSessions)) setCashSessions(erp.cashSessions);
    if (Array.isArray(erp.cashMovements)) setCashMovements(erp.cashMovements);
    if (Array.isArray(erp.accessinCashMovements) && erp.accessinCashMovements.length >= 500) {
      const snap = cashMovementsSeed().ACCESSIN_CASH_MOVEMENTS;
      const recent = cashSeed().ACCESSIN_CASH_SNAPSHOT?.recentMovements || [];
      setAccessinCashMovements(mergeAccessinCashMovements(
        mergeAccessinCashMovements(erp.accessinCashMovements, snap),
        recent,
      ));
    } else {
      const seed = cashMovementsSeed().ACCESSIN_CASH_MOVEMENTS;
      const recent = cashSeed().ACCESSIN_CASH_SNAPSHOT?.recentMovements || [];
      if (seed.length || recent.length) {
        setAccessinCashMovements((cur) => mergeAccessinCashMovements(
          mergeAccessinCashMovements(cur, seed),
          recent,
        ));
      }
    }
    if (Array.isArray(erp.accessinCheques)) setAccessinCheques(erp.accessinCheques);
    else setAccessinCheques(chequesSeed().ACCESSIN_CHEQUES);
    if (Array.isArray(erp.accessinCobranzas) && erp.accessinCobranzas.length >= 200) {
      setAccessinCobranzas(erp.accessinCobranzas);
    } else {
      const seed = cobranzasSeed().ACCESSIN_COBRANZAS;
      if (seed.length) setAccessinCobranzas((cur) => (cur?.length >= 200 ? cur : seed));
    }
    if (Array.isArray(erp.accessinSupplierPayments)) {
      setAccessinSupplierPayments(erp.accessinSupplierPayments);
    } else {
      setAccessinSupplierPayments(supplierPaymentsSeed().ACCESSIN_SUPPLIER_PAYMENTS);
    }
    if (Array.isArray(erp.accessinBankAccounts) && erp.accessinBankAccounts.length) {
      setAccessinBankAccounts(applySnapshotBankBalances(
        erp.accessinBankAccounts,
        bankAccountsSeed().ACCESSIN_BANK_ACCOUNTS
      ));
    } else {
      const seedBanks = bankAccountsSeed().ACCESSIN_BANK_ACCOUNTS;
      if (seedBanks.length) {
        setAccessinBankAccounts((cur) => applySnapshotBankBalances(cur, seedBanks));
      }
    }
    if (Array.isArray(erp.interestGenerators)) setInterestGenerators(erp.interestGenerators);
    if (Array.isArray(erp.interestRuns)) setInterestRuns(erp.interestRuns);
    if (Array.isArray(erp.discounts) && erp.discounts.length) {
      setDiscounts(erp.discounts);
    }
    if (Array.isArray(erp.feeExpenses) && erp.feeExpenses.length) {
      setFeeExpenses(resolveFeeExpenses(erp.feeExpenses));
    } else {
      setFeeExpenses(resolveFeeExpenses(null));
    }
    if (Array.isArray(erp.feePeriods) && erp.feePeriods.length) {
      setFeePeriods((cur) => resolveFeePeriods([...(cur || []), ...erp.feePeriods]));
    }
    // Si la nube aún no trajo cierres, no pisar localStorage / seed con un resolve vacío.
    if (Array.isArray(erp.memberCollectionImports)) {
      setMemberCollectionImports(erp.memberCollectionImports);
    }
    if (Array.isArray(erp.feeChartAccounts) && erp.feeChartAccounts.length) {
      setFeeChartAccounts(resolveFeeChartAccounts(erp.feeChartAccounts));
    } else {
      setFeeChartAccounts(resolveFeeChartAccounts(null));
    }
    if (Array.isArray(erp.memberAccountEntries)) {
      setMemberAccountEntries(erp.memberAccountEntries);
    }
    if (Array.isArray(erp.accountingReports)) {
      setAccountingReports(erp.accountingReports);
    }
    if (Array.isArray(erp.expenses)) setExpenses(erp.expenses);
    if (Array.isArray(erp.suppliers)) {
      // Preferir nube cuando ya tiene el padrón Accessin; si no, seed local.
      if (erp.suppliers.length >= 200) setSuppliers(erp.suppliers);
      else {
        const seed = suppliersSeed().ACCESSIN_SUPPLIERS;
        if (seed.length) setSuppliers((cur) => (cur?.length >= 200 ? cur : seed));
      }
    }
    if (Array.isArray(erp.retenciones)) setRetenciones(erp.retenciones);
    if (Array.isArray(erp.fiscalDocuments)) setFiscalDocuments(erp.fiscalDocuments);
    if (Array.isArray(erp.supplierPaymentImports)) setSupplierPaymentImports(erp.supplierPaymentImports);
    if (Array.isArray(erp.expenseImports)) setExpenseImports(erp.expenseImports);
    if (Array.isArray(erp.supplierEntries)) setSupplierEntries(erp.supplierEntries);
    if (Array.isArray(erp.otherIncomes)) setOtherIncomes(erp.otherIncomes);
    if (Array.isArray(erp.unidentifiedCollections)) setUnidentifiedCollections(withoutDemoTreasuryRows(erp.unidentifiedCollections));
    if (Array.isArray(erp.galiciaDebits)) setGaliciaDebits(withoutDemoTreasuryRows(erp.galiciaDebits));
    if (Array.isArray(erp.fixedExpenses)) setFixedExpenses(withoutDemoTreasuryRows(erp.fixedExpenses));
    if (Array.isArray(erp.fixedDiscounts)) setFixedDiscounts(withoutDemoTreasuryRows(erp.fixedDiscounts));
    if (Array.isArray(erp.paymentOrders)) setPaymentOrders(withoutDemoTreasuryRows(erp.paymentOrders));
    if (Array.isArray(erp.concessions)) {
      const loaded = sanitizeConcessionsList(erp.concessions);
      const next = loaded.length ? ensureClubConcessions(loaded) : loaded;
      concessionsRef.current = next;
      setConcessions(next);
      if (cloud()) {
        clubConcessionSeedsToPersist(loaded).forEach((row) => {
          void repos.upsertConcession(row).then((saved) => {
            setConcessions((prev) => {
              const withoutSeed = prev.filter((c) => c.id !== row.id && c.id !== saved.id);
              return ensureClubConcessions([...withoutSeed, saved]);
            });
          }).catch((err) => {
            console.error('No se pudo guardar la concesión faltante', row.portalCode || row.name, err?.message || err);
          });
        });
      }
    }
    if (Array.isArray(erp.alerts)) {
      setAlerts(syncConcessionAlerts(erp.alerts, concessionsRef.current));
    } else if (Array.isArray(erp.concessions)) {
      setAlerts((prev) => syncConcessionAlerts(prev, erp.concessions));
    }
    if (Array.isArray(erp.alertAcks)) {
      setAlertAcks((prev) => mergeAlertAcknowledgements(prev, erp.alertAcks));
    }
    if (Array.isArray(erp.clubEvents)) {
      setClubEvents(withoutDemoEventData(erp.clubEvents, []).events);
    }
    if (Array.isArray(erp.eventRegistrations)) {
      setEventRegistrations(withoutDemoEventData([], erp.eventRegistrations).registrations);
    }
    if (Array.isArray(erp.canonPayments)) setCanonPayments(erp.canonPayments);
  }, []);

  useEffect(() => {
    if (cloud()) return undefined;
    setJournalEntries((prev) => {
      const migrated = migrateJournalEntries(prev, chartOfAccounts);
      const changed = JSON.stringify(prev) !== JSON.stringify(migrated);
      return changed ? migrated : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => persist('jockey-chart-of-accounts', chartOfAccounts), [chartOfAccounts]);
  useEffect(() => persist('jockey-cash-registers-v2', cashRegisters), [cashRegisters]);
  useEffect(() => persist('jockey-cash-sessions', cashSessions), [cashSessions]);
  useEffect(() => persist('jockey-cash-movements', cashMovements), [cashMovements]);
  useEffect(() => persist('jockey-accessin-cash-movements-v1', accessinCashMovements), [accessinCashMovements]);
  useEffect(() => persist('jockey-accessin-cheques-v1', accessinCheques), [accessinCheques]);
  // El histórico de cobranzas es de solo lectura y se recupera del snapshot.
  // Duplicarlo en localStorage agota la cuota del navegador en el modo local.
  useEffect(() => persist('jockey-accessin-supplier-payments-v1', accessinSupplierPayments), [accessinSupplierPayments]);
  useEffect(() => persist('jockey-accessin-bank-accounts-v1', accessinBankAccounts), [accessinBankAccounts]);
  useEffect(() => persist('jockey-interest-generators-v1', interestGenerators), [interestGenerators]);
  useEffect(() => persist('jockey-interest-runs-v1', interestRuns), [interestRuns]);
  useEffect(() => persist('jockey-discounts-v1', discounts), [discounts]);
  useEffect(() => {
    setRuntimeDiscountRules(discounts);
  }, [discounts]);
  useEffect(() => {
    setFeePeriods((current) => resolveFeePeriods(current));
  }, []);
  useEffect(() => {
    clearStaleBusinessLocalCache();
  }, []);
  useEffect(() => persist('jockey-fee-expenses-v1', feeExpenses), [feeExpenses]);
  useEffect(() => {
    if (cloud()) return undefined;
    persist('jockey-fee-periods-v2', resolveFeePeriods(feePeriods));
    return undefined;
  }, [feePeriods]);
  useEffect(() => persist('jockey-member-collection-imports-v1', memberCollectionImports), [memberCollectionImports]);
  useEffect(() => persist('jockey-fee-chart-accounts-v1', feeChartAccounts), [feeChartAccounts]);
  useEffect(() => persist('jockey-member-account-entries-v1', memberAccountEntries), [memberAccountEntries]);
  useEffect(() => persist('jockey-accounting-reports-v1', accountingReports), [accountingReports]);
  useEffect(() => persist('jockey-expenses', expenses), [expenses]);
  useEffect(() => persist('jockey-suppliers-v3', suppliers), [suppliers]);
  useEffect(() => persist('jockey-retenciones-v1', retenciones), [retenciones]);
  useEffect(() => persist('jockey-fiscal-documents-v1', fiscalDocuments), [fiscalDocuments]);
  useEffect(() => persist('jockey-supplier-payment-imports-v1', supplierPaymentImports), [supplierPaymentImports]);
  useEffect(() => persist('jockey-expense-imports-v1', expenseImports), [expenseImports]);
  useEffect(() => persist('jockey-supplier-entries-v1', supplierEntries), [supplierEntries]);
  useEffect(() => persist('jockey-other-incomes-v1', otherIncomes), [otherIncomes]);
  useEffect(() => persist('jockey-unidentified-collections', unidentifiedCollections), [unidentifiedCollections]);
  useEffect(() => persist('jockey-galicia-debits', galiciaDebits), [galiciaDebits]);
  useEffect(() => persist('jockey-fixed-expenses', fixedExpenses), [fixedExpenses]);
  useEffect(() => persist('jockey-fixed-discounts', fixedDiscounts), [fixedDiscounts]);
  useEffect(() => persist('jockey-payment-orders', paymentOrders), [paymentOrders]);
  useEffect(() => persist('jockey-alerts', alerts), [alerts]);
  useEffect(() => persistAlertAcks(alertAcks), [alertAcks]);
  useEffect(() => persist('jockey-club-events', clubEvents), [clubEvents]);
  useEffect(() => persist('jockey-event-registrations', eventRegistrations), [eventRegistrations]);
  useEffect(() => persist('jockey-concessions', concessions), [concessions]);
  useEffect(() => persist('jockey-canon-payments', canonPayments), [canonPayments]);

  useEffect(() => {
    setAlerts((prev) => syncZondaAlert(prev, isZondaActive));
    // No escribir app_settings al hidratar: Zonda se guarda solo con acción explícita.
  }, [isZondaActive]);

  useEffect(() => {
    setAlerts((prev) => syncConcessionAlerts(prev, concessions));
  }, [concessions]);

  const addPostedEntry = useCallback(
    async (entryInput) => {
      const entry =
        entryInput.lines?.[0]?.accountId != null
          ? { status: 'posted', ...entryInput, concept: entryInput.concept || entryInput.description }
          : buildPostedEntry({ ...entryInput, chart: chartOfAccounts });
      if (cloud()) {
        const saved = await repos.insertJournalEntry(entry, { createdBy: userId });
        setJournalEntries((prev) => [saved, ...prev]);
        return saved;
      }
      setJournalEntries((prev) => [entry, ...prev]);
      return entry;
    },
    [chartOfAccounts, setJournalEntries, userId]
  );

  const openRegister = useCallback(
    async (cashRegisterId, openingBalance) => {
      const { session, created } = ensureOpenCashSession(cashSessions, cashRegisterId, {
        openingBalance: Number(openingBalance) || 0,
        openedBy: userId || 'admin-local',
      });
      if (!created) return session;
      if (cloud()) {
        if (!userId) throw new Error('Sesión de usuario requerida para abrir caja.');
        const saved = await repos.insertCashSession({ ...session, openedBy: userId });
        setCashSessions((prev) => [saved, ...prev]);
        return saved;
      }
      setCashSessions((prev) => [session, ...prev]);
      return session;
    },
    [cashSessions, userId]
  );

  /** La caja del club no se cierra: queda siempre operativa. */
  const closeRegister = useCallback(
    async () => {
      refuseCashSessionClose();
    },
    []
  );

  const addCashMovement = useCallback(
    async ({ cashRegisterId, movementType, amount, concept, relatedAccountId, memberId }) => {
      let session = getOpenSession(cashSessions, cashRegisterId);
      if (!session) {
        session = await openRegister(cashRegisterId, 0);
      }
      const register = cashRegisters.find((r) => r.id === cashRegisterId);
      if (!register) throw new Error('Caja no encontrada.');

      const entry = buildCashMovementEntry({
        date: todayISODateAR(),
        concept,
        cashAccountId: register.accountId,
        relatedAccountId,
        amount,
        movementType,
        chart: chartOfAccounts,
      });

      if (cloud()) {
        const savedEntry = await repos.insertJournalEntry(entry, { createdBy: userId });
        const movement = await repos.insertCashMovement({
          cashSessionId: session.id,
          movementType,
          amount: Number(amount),
          concept: concept.trim(),
          relatedAccountId,
          memberDbId: null,
          journalEntryId: savedEntry.id,
          createdBy: userId,
        });
        setCashMovements((prev) => [movement, ...prev]);
        setJournalEntries((prev) => [savedEntry, ...prev]);
        return movement;
      }

      const movement = {
        id: `cm-${Date.now()}`,
        cashSessionId: session.id,
        movementType,
        amount: Number(amount),
        concept: concept.trim(),
        relatedAccountId,
        memberId: memberId || null,
        journalEntryId: entry.id,
        createdAt: new Date().toISOString(),
      };
      setCashMovements((prev) => [movement, ...prev]);
      setJournalEntries((prev) => [entry, ...prev]);
      return movement;
    },
    [cashSessions, cashRegisters, chartOfAccounts, setJournalEntries, userId, openRegister]
  );

  const recordPoolSeasonSale = useCallback(async sale => {
    const saved = await repos.recordPoolSeasonSale(sale);
    setJournalEntries(rows => [saved.journal, ...rows.filter(row => row.id !== saved.journal.id)]);
    if (saved.movement) {
      setCashMovements(rows => [saved.movement, ...rows.filter(row => row.id !== saved.movement.id)]);
    }
    return saved;
  }, [setJournalEntries, setCashMovements]);

  const recordPoolGuestSale = useCallback(async sale => {
    const saved = await repos.recordPoolGuestSale(sale);
    setJournalEntries(rows => [saved.journal, ...rows.filter(row => row.id !== saved.journal.id)]);
    if (saved.movement) setCashMovements(rows => [saved.movement, ...rows.filter(row => row.id !== saved.movement.id)]);
    return saved;
  }, [setJournalEntries, setCashMovements]);

  const recordPoolCanon = useCallback(
    async ({ amount, concept, memberDbId, date, method = 'efectivo', bankJournal = null }) => {
      const fee = Number(amount);
      if (!fee || fee <= 0) throw new Error('Importe de canon inválido.');
      const description = String(concept || 'Derecho a pileta').trim();
      const when = date || todayAR();
      const payMethod = String(method || 'efectivo').toLowerCase();
      if (cloud()) {
        const saved = await repos.recordPoolCanon({
          amount: fee,
          concept: description,
          memberDbId: memberDbId || null,
          date: when,
          method: payMethod,
          bankJournal: bankJournal || null,
        });
        // Hidrata libro + caja en memoria para que Tesorería / cobranzas vean el canon al toque.
        // Operario de pileta no lee journal/cash por RLS: armamos el espejo desde el plan local.
        const journalId = saved?.journalEntry?.id || null;
        const movementId = saved?.movement?.id || null;
        const needsCash = payMethod === 'efectivo';
        const isCardPos = payMethod === 'tarjeta' || payMethod === 'pos';
        const incomeAccountId = resolveAccountId(chartOfAccounts, 'Reservas e Instalaciones');
        const debitAccountName = needsCash
          ? 'Caja General'
          : (isCardPos ? (bankJournal || 'Tarjetas a cobrar') : (bankJournal || 'Banco Macro'));
        const debitAccountId = needsCash
          ? (pickGeneralCashRegister(cashRegisters, chartOfAccounts)?.accountId
            || resolveAccountId(chartOfAccounts, 'Caja General'))
          : resolveAccountId(chartOfAccounts, debitAccountName);
        let journal = null;
        let movement = null;
        try {
          [journal, movement] = await Promise.all([
            journalId && typeof repos.getJournalEntry === 'function' ? repos.getJournalEntry(journalId) : null,
            movementId && typeof repos.getCashMovement === 'function' ? repos.getCashMovement(movementId) : null,
          ]);
        } catch {
          journal = null;
          movement = null;
        }
        if (!journal && journalId && incomeAccountId && debitAccountId) {
          journal = {
            id: journalId,
            date: when,
            concept: description,
            description,
            status: 'posted',
            sourceModule: 'pileta',
            lines: [
              { accountId: debitAccountId, debit: fee, credit: 0, memo: debitAccountName },
              { accountId: incomeAccountId, debit: 0, credit: fee, memo: 'Derecho a pileta' },
            ],
          };
        }
        if (!movement && movementId && needsCash) {
          const register = pickGeneralCashRegister(cashRegisters, chartOfAccounts);
          const session = register ? getOpenSession(cashSessions, register.id) : null;
          movement = {
            id: movementId,
            cashSessionId: saved?.sessionId || session?.id || null,
            movementType: 'income',
            amount: fee,
            concept: description,
            relatedAccountId: incomeAccountId || null,
            memberId: memberDbId || null,
            journalEntryId: journalId,
            createdAt: new Date().toISOString(),
          };
        }
        if (journal?.id) {
          setJournalEntries((prev) => (
            prev.some((row) => String(row.id) === String(journal.id)) ? prev : [journal, ...prev]
          ));
        }
        if (movement?.id) {
          setCashMovements((prev) => (
            prev.some((row) => String(row.id) === String(movement.id)) ? prev : [movement, ...prev]
          ));
        }
        return {
          ...saved,
          journalEntry: journal || saved.journalEntry,
          movement: movement || saved.movement,
        };
      }
      const incomeAccountId = resolveAccountId(chartOfAccounts, 'Reservas e Instalaciones');
      if (!incomeAccountId) throw new Error('Falta la cuenta Reservas e Instalaciones en el plan.');
      const needsCash = payMethod === 'efectivo';
      const isCardPos = payMethod === 'tarjeta' || payMethod === 'pos';
      let debitAccountId = null;
      let session = null;
      let register = null;
      let debitName = 'Caja General';
      if (needsCash) {
        register = pickGeneralCashRegister(cashRegisters, chartOfAccounts);
        if (!register) throw new Error('No hay Caja General configurada.');
        debitAccountId = register.accountId;
        session = getOpenSession(cashSessions, register.id);
        if (!session) {
          session = await openRegister(register.id, 0);
        }
      } else {
        debitName = isCardPos
          ? (bankJournal || 'Tarjetas a cobrar')
          : (bankJournal || 'Banco Macro');
        debitAccountId = resolveAccountId(chartOfAccounts, debitName);
        if (!debitAccountId) throw new Error(`No está la cuenta ${debitName} en el plan.`);
      }
      const entry = buildPostedEntry({
        date: when,
        description,
        lines: [
          { accountId: debitAccountId, debit: fee, credit: 0 },
          { accountId: incomeAccountId, debit: 0, credit: fee },
        ],
        sourceModule: 'pileta',
        chart: chartOfAccounts,
      });
      let movement = null;
      if (needsCash && session) {
        movement = {
          id: `cm-${Date.now()}`,
          cashSessionId: session.id,
          movementType: 'income',
          amount: fee,
          concept: entry.description,
          relatedAccountId: incomeAccountId,
          memberId: memberDbId || null,
          journalEntryId: entry.id,
          createdAt: new Date().toISOString(),
        };
        setCashMovements((prev) => [movement, ...prev]);
      }
      setJournalEntries((prev) => [entry, ...prev]);
      return {
        journalEntry: entry,
        movement,
        paymentMethod: payMethod,
        bankJournal: needsCash ? null : debitName,
      };
    },
    [cashRegisters, cashSessions, chartOfAccounts, setJournalEntries, setCashMovements, openRegister]
  );

  const openPoolDayCash = useCallback(async () => {
    if (!cloud()) {
      const register = pickGeneralCashRegister(cashRegisters, chartOfAccounts);
      if (!register) throw new Error('No hay Caja General configurada.');
      const alreadyOpen = Boolean(getOpenSession(cashSessions, register.id));
      const session = await openRegister(register.id, 0);
      return { ...session, openedNow: !alreadyOpen };
    }
    const session = await repos.openPoolDayCash();
    setCashSessions((prev) => (
      prev.some((row) => row.id === session.id) ? prev : [session, ...prev]
    ));
    setCloudPoolDayCashOpen(true);
    return session;
  }, [cashRegisters, cashSessions, chartOfAccounts, openRegister]);

  const refreshPoolDayCash = useCallback(async () => {
    if (!cloud()) return true;
    try {
      const open = await repos.getPoolDayCashOpen();
      setCloudPoolDayCashOpen(Boolean(open));
      return Boolean(open);
    } catch {
      return null;
    }
  }, []);

  /** En cloud no se abren cajas al montar: eso pegaba POST cash_sessions (403) a cualquier rol. */
  useEffect(() => {
    if (cloud()) return undefined;
    const missing = (cashRegisters || []).filter(
      (reg) => reg?.isActive !== false && reg?.id && !getOpenSession(cashSessions, reg.id),
    );
    if (!missing.length) return undefined;
    void Promise.all(missing.map((reg) => openRegister(reg.id, 0).catch(() => null)));
    return undefined;
  }, [cashRegisters, cashSessions, openRegister]);

  const transferCash = useCallback(
    async ({ fromRegisterId, toAccountId, amount, concept }) => {
      const fromRegister = cashRegisters.find((r) => r.id === fromRegisterId);
      if (!fromRegister) throw new Error('Caja origen no encontrada.');
      let fromSession = getOpenSession(cashSessions, fromRegisterId);
      if (!fromSession) {
        fromSession = await openRegister(fromRegisterId, 0);
      }
      if (!toAccountId) throw new Error('Seleccione destino del traspaso.');
      if (toAccountId === fromRegister.accountId) {
        throw new Error('El destino no puede ser la misma cuenta de origen.');
      }
      const amt = Number(amount);
      if (!amt || amt <= 0) throw new Error('Importe inválido.');

      const entry = buildCashTransferEntry({
        date: todayISODateAR(),
        concept: concept?.trim() || `Traspaso desde ${fromRegister.name}`,
        fromAccountId: fromRegister.accountId,
        toAccountId,
        amount: amt,
        chart: chartOfAccounts,
      });

      if (cloud()) {
        const savedEntry = await repos.insertJournalEntry(entry, { createdBy: userId });
        const outMove = await repos.insertCashMovement({
          cashSessionId: fromSession.id,
          movementType: 'transfer_out',
          amount: amt,
          concept: concept?.trim() || savedEntry.concept,
          relatedAccountId: toAccountId,
          journalEntryId: savedEntry.id,
          createdBy: userId,
        });
        setCashMovements((prev) => [outMove, ...prev]);
        setJournalEntries((prev) => [savedEntry, ...prev]);
        return { entry: savedEntry, movements: [outMove] };
      }

      const stamp = Date.now();
      const conceptText = concept?.trim() || entry.description;
      const outMove = {
        id: `cm-${stamp}-out`,
        cashSessionId: fromSession.id,
        movementType: 'transfer_out',
        amount: amt,
        concept: conceptText,
        relatedAccountId: toAccountId,
        memberId: null,
        journalEntryId: entry.id,
        createdAt: new Date().toISOString(),
      };
      setCashMovements((prev) => [outMove, ...prev]);
      setJournalEntries((prev) => [entry, ...prev]);
      return { entry, movements: [outMove] };
    },
    [cashRegisters, cashSessions, chartOfAccounts, setJournalEntries, userId, openRegister]
  );

  const submitExpense = useCallback(async (payload) => {
    const matched = payload?.supplierId
      ? null
      : matchSupplierByName(suppliers, payload?.vendorName);
    const expense = createExpenseDraft({
      ...payload,
      supplierId: payload?.supplierId || matched?.id || null,
    });
    if (cloud()) {
      const saved = await repos.upsertExpense(expense);
      setExpenses((prev) => [saved, ...prev]);
      return saved;
    }
    setExpenses((prev) => [expense, ...prev]);
    return expense;
  }, [suppliers]);

  const setExpenseApproved = useCallback(async (expenseId) => {
    setExpenses((prev) => {
      const next = prev.map((e) => (e.id === expenseId ? approveExpense(e) : e));
      const target = next.find((e) => e.id === expenseId);
      if (cloud() && target) repos.upsertExpense(target).catch(() => {});
      return next;
    });
  }, []);

  const setExpenseRejected = useCallback(async (expenseId, reason) => {
    setExpenses((prev) => {
      const next = prev.map((e) => (e.id === expenseId ? rejectExpense(e, reason) : e));
      const target = next.find((e) => e.id === expenseId);
      if (cloud() && target) repos.upsertExpense(target).catch(() => {});
      return next;
    });
  }, []);

  const setExpensePaid = useCallback(
    async (expenseId) => {
      const target = expenses.find((e) => e.id === expenseId);
      if (!target) return;
      const chart = ensureTaxAccounts(chartOfAccounts);
      const { expense, journalEntry } = payExpense(target, chart);
      const compra = compraFromExpense(expense);
      if (cloud()) {
        const savedEntry = await repos.insertJournalEntry(journalEntry, { createdBy: userId });
        const savedExp = await repos.upsertExpense({ ...expense, journalEntryId: savedEntry.id });
        setExpenses((prev) => prev.map((e) => (e.id === expenseId ? savedExp : e)));
        setJournalEntries((entries) => [savedEntry, ...entries]);
        if (compra) {
          const linked = { ...compra, journalEntryId: savedEntry.id };
          const savedDoc = await repos.upsertFiscalDocument(linked);
          setFiscalDocuments((prev) => {
            const idx = prev.findIndex((row) => row.id === savedDoc.id);
            if (idx === -1) return [savedDoc, ...prev];
            const next = [...prev];
            next[idx] = savedDoc;
            return next;
          });
        }
        return;
      }
      setExpenses((prev) => prev.map((e) => (e.id === expenseId ? expense : e)));
      setJournalEntries((entries) => [journalEntry, ...entries]);
      if (compra) {
        setFiscalDocuments((prev) => {
          const linked = { ...compra, journalEntryId: journalEntry.id };
          const idx = prev.findIndex((row) => row.id === linked.id);
          if (idx === -1) return [linked, ...prev];
          const next = [...prev];
          next[idx] = linked;
          return next;
        });
      }
    },
    [chartOfAccounts, expenses, setJournalEntries, userId]
  );

  const publishAlert = useCallback(async (payload) => {
    const alert = createAlert(payload);
    if (cloud()) {
      const saved = await repos.upsertAlert(alert);
      setAlerts((prev) => [saved, ...prev]);
      return saved;
    }
    setAlerts((prev) => [alert, ...prev]);
    return alert;
  }, []);

  const deactivateAlert = useCallback(async (alertId) => {
    const patch = { isActive: false, endsAt: new Date().toISOString() };
    setAlerts((prev) => prev.map((a) => (a.id === alertId ? { ...a, ...patch } : a)));
    if (cloud()) {
      const current = alerts.find((a) => a.id === alertId);
      if (current) await repos.upsertAlert({ ...current, ...patch });
    }
  }, [alerts]);

  const ackAlert = useCallback(async (alertOrId, profileId = 'local-user') => {
    const alert = typeof alertOrId === 'object' && alertOrId ? alertOrId : null;
    const alertId = alert ? alert.id : alertOrId;
    const alertCode = alert ? alert.code : null;
    if (!alertId) return;
    setAlertAcks((prev) => acknowledgeAlert(prev, alertId, profileId, alertCode, { alert }));
    if (cloud() && PROFILE_UUID_RE.test(String(profileId))) {
      try {
        await repos.ackAlert(alertId, profileId);
      } catch {
        /* local ack already persisted */
      }
    }
  }, []);

  const upsertConcession = useCallback(async (concession) => {
    if (cloud()) {
      const saved = await repos.upsertConcession(concession);
      setConcessions((prev) => {
        const withoutTemp = prev.filter((c) => c.id !== concession.id && c.id !== saved.id);
        const idx = withoutTemp.findIndex((c) => c.id === saved.id);
        if (idx === -1) return [saved, ...withoutTemp];
        const next = [...withoutTemp];
        next[idx] = saved;
        return next;
      });
      return saved;
    }
    const list = upsertConcessionDomain([], concession);
    const local = list[0] || concession;
    setConcessions((prev) => upsertConcessionDomain(prev, local));
    return local;
  }, []);

  const renewConcessionContract = useCallback((concessionId, options = {}) => {
    const months = typeof options === 'number' ? options : (options.months ?? 12);
    const rest = typeof options === 'number' ? {} : options;
    setConcessions((prev) => {
      const next = prev.map((c) => (c.id === concessionId ? renewConcession(c, { months, ...rest }) : c));
      const target = next.find((c) => c.id === concessionId);
      if (cloud() && target) repos.upsertConcession(target).catch(() => {});
      return next;
    });
  }, []);

  const setConcessionStatus = useCallback((concessionId, statusManual) => {
    setConcessions((prev) => {
      const next = prev.map((c) => (c.id === concessionId ? { ...c, statusManual, status: statusManual } : c));
      const target = next.find((c) => c.id === concessionId);
      if (cloud() && target) repos.upsertConcession(target).catch(() => {});
      return next;
    });
  }, []);

  const toggleConcessionChecklist = useCallback((concessionId, itemId, done) => {
    setConcessions((prev) => {
      const next = prev.map((c) => (c.id === concessionId ? setChecklistItem(c, itemId, done) : c));
      const target = next.find((c) => c.id === concessionId);
      if (cloud() && target) repos.upsertConcession(target).catch(() => {});
      return next;
    });
  }, []);

  const addDocToConcession = useCallback(async (concessionId, doc, baseConcession = null) => {
    // baseConcession evita carrera tras el alta (el state aún no hidrató el id nuevo)
    let current =
      (baseConcession && String(baseConcession.id) === String(concessionId) ? baseConcession : null)
      || concessions.find((c) => String(c.id) === String(concessionId));

    if (!current && cloud()) {
      const list = await repos.listConcessions();
      current = (list || []).find((c) => String(c.id) === String(concessionId)) || null;
      if (list) setConcessions(list);
    }
    if (!current) throw new Error('Concesión no encontrada.');

    const updated = addConcessionDocument(current, doc);
    if (cloud()) {
      const saved = await repos.upsertConcession(updated);
      setConcessions((prev) => {
        const exists = prev.some((c) => c.id === concessionId || c.id === saved.id);
        if (!exists) return [saved, ...prev];
        return prev.map((c) => (c.id === concessionId || c.id === saved.id ? saved : c));
      });
      return saved;
    }
    setConcessions((prev) => prev.map((c) => (c.id === concessionId ? updated : c)));
    return updated;
  }, [concessions]);

  const removeDocFromConcession = useCallback(async (concessionId, docId) => {
    const current = concessions.find((c) => c.id === concessionId);
    if (!current) return;
    const updated = removeConcessionDocument(current, docId);
    if (cloud()) {
      const saved = await repos.upsertConcession(updated);
      setConcessions((prev) => prev.map((c) => (c.id === concessionId || c.id === saved.id ? saved : c)));
      return;
    }
    setConcessions((prev) => prev.map((c) => (c.id === concessionId ? updated : c)));
  }, [concessions]);

  const recordCanonPayment = useCallback(
    async (payload) => {
      const concession = concessions.find((c) => c.id === payload.concessionId);
      if (!concession) throw new Error('Concesión no encontrada.');
      const amount = Number(payload.amount) || Number(concession.monthlyFee) || 0;
      if (!(amount > 0)) throw new Error('Indicá el importe del canon.');
      const payment = createCanonPayment({
        ...payload,
        amount,
        recordedBy: payload.recordedBy || userId || null,
        recordedByName: payload.recordedByName
          || String(payload.actorName || '').trim()
          || null,
      });
      const entry = buildCanonJournalEntry(payment, concession, chartOfAccounts);
      const receipt = `CAN-${String(Date.now()).slice(-8)}`;
      const register = pickGeneralCashRegister(cashRegisters, chartOfAccounts);
      let cashMovement = null;

      if (cloud()) {
        const savedEntry = await repos.insertJournalEntry(entry, { createdBy: userId });
        if (register && amount > 0) {
          let session = getOpenSession(cashSessions, register.id);
          if (!session) {
            session = await openRegister(register.id, 0);
          }
          cashMovement = await repos.insertCashMovement({
            cashSessionId: session.id,
            movementType: 'income',
            amount,
            concept: `Canon · ${concession.name} · ${payment.period}`,
            relatedAccountId: resolveAccountId(
              chartOfAccounts,
              concession.incomeAccountId || 'coa-4.1.04',
            ) || resolveAccountId(chartOfAccounts, 'Concesión Gastronómica'),
            memberDbId: null,
            journalEntryId: savedEntry.id,
            createdBy: userId,
          });
          setCashMovements((prev) => [cashMovement, ...prev]);
        }
        const withReceipt = {
          ...payment,
          receipt,
          journalEntryId: savedEntry.id,
          cashMovementId: cashMovement?.id || null,
        };
        const savedPay = await repos.insertCanonPayment(withReceipt);
        setCanonPayments((prev) => [savedPay, ...prev]);
        setJournalEntries((prev) => [savedEntry, ...prev]);
        return savedPay;
      }

      if (register && amount > 0) {
        let session = getOpenSession(cashSessions, register.id);
        if (!session) {
          session = await openRegister(register.id, 0);
        }
        cashMovement = {
          id: `cm-canon-${Date.now()}`,
          cashSessionId: session.id,
          movementType: 'income',
          amount,
          concept: `Canon · ${concession.name} · ${payment.period}`,
          relatedAccountId: resolveAccountId(
            chartOfAccounts,
            concession.incomeAccountId || 'coa-4.1.04',
          ) || resolveAccountId(chartOfAccounts, 'Concesión Gastronómica'),
          journalEntryId: entry.id,
          createdAt: payment.recordedAt,
          createdBy: payment.recordedBy,
        };
        setCashMovements((prev) => [cashMovement, ...prev]);
      }
      const withReceipt = {
        ...payment,
        receipt,
        journalEntryId: entry.id,
        cashMovementId: cashMovement?.id || null,
      };
      setCanonPayments((prev) => [withReceipt, ...prev]);
      setJournalEntries((prev) => [entry, ...prev]);
      return withReceipt;
    },
    [
      concessions,
      chartOfAccounts,
      cashRegisters,
      cashSessions,
      openRegister,
      setJournalEntries,
      setCashMovements,
      userId,
    ]
  );

  const addClubEvent = useCallback(async (payload) => {
    const zonesDraft = Array.isArray(payload.zones) && payload.zones.length ? zonesForSave(payload.zones) : null;
    if (zonesDraft) {
      const errors = validateZonesDraft(zonesDraft);
      if (errors.length) throw new Error(errors[0]);
    }
    const event = createClubEvent({
      ...payload,
      capacity: zonesDraft ? zonesDraft.reduce((s, z) => s + z.capacity, 0) : payload.capacity,
    });
    if (cloud()) {
      const saved = await repos.upsertClubEvent(event);
      const zones = zonesDraft ? await repos.saveFiestaZones(saved.id, zonesDraft) : [];
      const withZones = { ...saved, zones };
      setClubEvents((prev) => [withZones, ...prev]);
      return withZones;
    }
    const local = {
      ...event,
      zones: (zonesDraft || []).map((z) => ({ ...z, id: `${event.id}-z${z.code}`, eventId: event.id })),
    };
    setClubEvents((prev) => [local, ...prev]);
    return local;
  }, []);

  const saveEventZones = useCallback(async (eventId, zones) => {
    const clean = zonesForSave(zones);
    const errors = validateZonesDraft(clean);
    if (errors.length) throw new Error(errors[0]);
    const saved = cloud()
      ? await repos.saveFiestaZones(eventId, clean)
      : clean.map((z) => ({ ...z, id: `${eventId}-z${z.code}`, eventId }));
    setClubEvents((prev) => prev.map((e) => (e.id === eventId
      ? { ...e, zones: saved, capacity: saved.reduce((s, z) => s + (Number(z.capacity) || 0), 0) }
      : e)));
    return saved;
  }, []);

  const upsertSupplier = useCallback(async (supplier) => {
    if (cloud()) {
      const saved = await repos.upsertSupplier(supplier);
      setSuppliers((prev) => {
        const idx = prev.findIndex((s) => s.id === saved.id);
        if (idx === -1) return [saved, ...prev];
        const next = [...prev];
        next[idx] = saved;
        return next;
      });
      return saved;
    }
    setSuppliers((prev) => {
      const idx = prev.findIndex((s) => s.id === supplier.id);
      if (idx === -1) return [supplier, ...prev];
      const next = [...prev];
      next[idx] = supplier;
      return next;
    });
    return supplier;
  }, []);

  const toggleSupplierStatus = useCallback((supplierId, status) => {
    setSuppliers((prev) => {
      const next = prev.map((s) => (s.id === supplierId ? setSupplierStatus(s, status) : s));
      const target = next.find((s) => s.id === supplierId);
      if (cloud() && target) repos.upsertSupplier(target).catch(() => {});
      return next;
    });
  }, []);

  const upsertRetencion = useCallback(async (item) => {
    if (cloud()) {
      const saved = await repos.upsertRetencion(item);
      setRetenciones((prev) => {
        const idx = prev.findIndex((r) => r.id === saved.id);
        if (idx === -1) return [saved, ...prev];
        const next = [...prev];
        next[idx] = saved;
        return next;
      });
      return saved;
    }
    setRetenciones((prev) => {
      const idx = prev.findIndex((r) => r.id === item.id);
      if (idx === -1) return [item, ...prev];
      const next = [...prev];
      next[idx] = item;
      return next;
    });
    return item;
  }, []);

  const importSupplierPayments = useCallback(async ({ batch, payments }) => {
    const savedPayments = [];
    for (const payment of payments || []) {
      if (cloud()) {
        try {
          const saved = await repos.upsertPaymentOrder(payment);
          savedPayments.push(saved);
        } catch {
          savedPayments.push(payment);
        }
      } else {
        savedPayments.push(payment);
      }
    }

    setPaymentOrders((prev) => [...savedPayments, ...prev]);

    let savedBatch = {
      ...batch,
      paymentIds: savedPayments.map((p) => p.id),
    };
    if (cloud()) {
      try {
        savedBatch = await repos.upsertSupplierPaymentImport(savedBatch);
      } catch {
        /* historial local si falla nube */
      }
    }
    setSupplierPaymentImports((prev) => [savedBatch, ...prev]);
    return savedBatch;
  }, []);

  const importExpenses = useCallback(async ({ batch, expenses: imported }) => {
    const savedExpenses = [];
    for (const expense of imported || []) {
      if (cloud()) {
        try {
          const saved = await repos.upsertExpense(expense);
          savedExpenses.push(saved);
        } catch {
          savedExpenses.push(expense);
        }
      } else {
        savedExpenses.push(expense);
      }
    }
    setExpenses((prev) => [...savedExpenses, ...prev]);

    let savedBatch = {
      ...batch,
      expenseIds: savedExpenses.map((e) => e.id),
    };
    if (cloud()) {
      try {
        savedBatch = await repos.upsertExpenseImport(savedBatch);
      } catch {
        /* historial local */
      }
    }
    setExpenseImports((prev) => [savedBatch, ...prev]);
    return savedBatch;
  }, []);

  const createSupplierEntry = useCallback(async (entry) => {
    let savedEntry = entry;
    let payment = null;

    if (entry.type === 'pago') {
      const stamp = new Date();
      payment = {
        id: `po-ent-${stamp.getTime()}`,
        number: `OP-ENT-${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}-${String(stamp.getHours()).padStart(2, '0')}${String(stamp.getMinutes()).padStart(2, '0')}`,
        date: entry.date || todayAR(stamp),
        payee: entry.supplierName,
        concept: entry.concept || entry.typeLabel || 'Pago',
        amount: Number(entry.amount) || 0,
        status: 'paid',
        paymentMethod: entry.paymentMethod || 'transferencia',
        supplierId: entry.supplierId || null,
        accessinCode: entry.accessinCode || '',
        invoiceNumber: entry.invoiceNumber || '',
        entryId: entry.id,
        createdAt: stamp.toISOString(),
      };
      savedEntry = { ...entry, paymentOrderId: payment.id };
    }

    if (cloud()) {
      try {
        savedEntry = await repos.upsertSupplierEntry(savedEntry);
      } catch {
        /* local fallback */
      }
      if (payment) {
        try {
          payment = await repos.upsertPaymentOrder({ ...payment, entryId: savedEntry.id });
          savedEntry = { ...savedEntry, paymentOrderId: payment.id };
          savedEntry = await repos.upsertSupplierEntry(savedEntry);
        } catch {
          /* keep local payment */
        }
      }
    }

    if (payment) {
      const linked = { ...payment, entryId: savedEntry.id };
      if (!savedEntry.paymentOrderId && linked.id) {
        savedEntry = { ...savedEntry, paymentOrderId: linked.id };
      }
      payment = linked;
      setPaymentOrders((prev) => [payment, ...prev]);
    }

    setSupplierEntries((prev) => [savedEntry, ...prev]);
    return savedEntry;
  }, []);

  const createOtherIncomeRecord = useCallback(async (item) => {
    if (cloud()) {
      if (item.shift) {
        const { income, journal } = await repos.recordPorterShift(item);
        setJournalEntries(prev => [journal, ...prev.filter(row => row.id !== journal.id)]);
        setOtherIncomes(prev => [income, ...prev.filter(row => row.id !== income.id)]);
        return income;
      }
      // Primero el ingreso (UUID real), después el asiento con sourceId = id.
      let saved = await repos.upsertOtherIncome({ ...item, journalEntryId: null });
      const entry = journalForOtherIncome({ ...item, ...saved, id: saved.id }, chartOfAccounts);
      const savedEntry = await repos.insertJournalEntry(entry, { createdBy: userId });
      saved = await repos.upsertOtherIncome({ ...saved, journalEntryId: savedEntry.id });
      setJournalEntries((prev) => [savedEntry, ...prev]);
      setOtherIncomes((prev) => [saved, ...prev.filter((row) => row.id !== saved.id)]);
      return saved;
    }
    const entry = journalForOtherIncome(item, chartOfAccounts);
    const saved = { ...item, journalEntryId: entry.id };
    setJournalEntries((prev) => [entry, ...prev]);
    setOtherIncomes((prev) => [saved, ...prev]);
    return saved;
  }, [chartOfAccounts, setJournalEntries, userId]);

  const upsertAccessinBankAccount = useCallback((input) => {
    setAccessinBankAccounts((prev) => upsertBankAccount(prev, input));
  }, []);

  const deleteAccessinBankAccount = useCallback((id) => {
    setAccessinBankAccounts((prev) => softDeleteBankAccount(prev, id));
  }, []);

  const addAccessinBankAccountEntry = useCallback((accountId, entry) => {
    let result;
    setAccessinBankAccounts((prev) => {
      result = applyBankAccountEntry(prev, accountId, entry);
      return result.accounts;
    });
    if (result?.movement) {
      setAccessinCashMovements((prev) => [result.movement, ...prev]);
    }
    return result?.movement;
  }, []);

  const upsertInterestGeneratorRecord = useCallback(async (input) => {
    if (cloud()) {
      const saved = await repos.upsertInterestGenerator(input);
      setInterestGenerators((prev) => upsertInterestGenerator(prev, saved));
      return saved;
    }
    setInterestGenerators((prev) => upsertInterestGenerator(prev, input));
    return input;
  }, []);

  const deleteInterestGeneratorRecord = useCallback(async (id) => {
    if (cloud()) await repos.deactivateInterestGenerator(id);
    setInterestGenerators((prev) => softDeleteInterestGenerator(prev, id));
  }, []);

  const recordInterestRun = useCallback(async (result) => {
    if (!result?.run) return null;
    if (cloud()) await repos.saveInterestRun(result.run);
    setInterestRuns((prev) => [result.run, ...(prev || [])]);
    return result;
  }, []);

  const cancelInterestRunRecord = useCallback(async (runId) => {
    if (cloud()) await repos.cancelInterestRunRecord(runId);
    let cancelled = null;
    setInterestRuns((prev) => {
      const current = (prev || []).find((r) => r.id === runId) || null;
      cancelled = current;
      return cancelInterestRunDomain(prev, runId);
    });
    return cancelled;
  }, []);

  const upsertDiscountRecord = useCallback((input) => {
    setDiscounts((prev) => upsertDiscount(prev, input));
  }, []);

  const deleteDiscountRecord = useCallback((id) => {
    setDiscounts((prev) => softDeleteDiscount(prev, id));
  }, []);

  const upsertFeeExpenseRecord = useCallback((input) => {
    setFeeExpenses((prev) => upsertFeeExpense(prev, input));
  }, []);

  const deleteFeeExpenseRecord = useCallback((id) => {
    setFeeExpenses((prev) => softDeleteFeeExpense(prev, id));
  }, []);

  const setFeePeriodsList = useCallback((next) => {
    setFeePeriods(resolveFeePeriods(Array.isArray(next) ? next : []));
  }, []);

  const persistFeePeriod = useCallback(async (period) => {
    if (!period) return null;
    if (!cloud()) return period;
    // Todo cambio de liquidación (borrador con pack, pendiente, procesada) va a Supabase.
    if (!feePeriodNeedsClosure(period)) return period;
    try {
      const saved = await repos.upsertFeePeriodClosure(period);
      if (saved?.id) {
        setFeePeriods((cur) => resolveFeePeriods(
          (cur || []).map((item) => (item.id === saved.id ? { ...item, ...saved } : item)),
        ));
      }
      return saved || period;
    } catch (err) {
      const msg = String(err?.message || err || '');
      // Ya la promovió el cron (u otro cliente): no tratar como éxito para imputar de nuevo.
      if (/procesada no se modifica/i.test(msg)) {
        return { ...period, status: 'processed', _alreadyProcessed: true };
      }
      throw err;
    }
  }, []);

  const reopenProcessedFeePeriod = useCallback(async (period, reason, members = [], meta = {}) => {
    const preview = reopenFeePeriod(period, reason, meta);
    let result = preview;
    if (cloud()) {
      const saved = await repos.reopenFeePeriodRecord(period.id, reason);
      const balances = new Map(
        (saved.reversals || []).map((row) => [String(row.memberId), row.outstandingBalance]),
      );
      result = {
        period: saved.period,
        reversals: preview.reversals.map((row) => ({
          ...row,
          outstandingBalance: balances.get(String(row.memberId)),
        })),
      };
    }
    const built = ledgerLinesFromCharges(
      feeChartAccounts,
      members,
      preview.reversals,
      { ...period, label: periodLabel(period) },
    );
    setFeePeriods((prev) => (prev || []).map((item) => (
      item.id === result.period.id ? result.period : item
    )));
    setFeeChartAccounts((prev) => prev.map((account) => {
      const sub = built.deltas.get(account.id) || 0;
      if (!sub) return account;
      return {
        ...account,
        balance: Math.round((Number(account.balance) - sub) * 100) / 100,
      };
    }));
    return result;
  }, [feeChartAccounts]);

  const applyMemberBalanceDeltas = useCallback(async (deltas) => {
    if (!cloud()) return;
    await repos.applyMemberBalanceDeltas(deltas);
  }, []);

  const feePromoteRef = useRef({ running: false, key: '' });
  const feeAutoRef = useRef({ running: false, key: '' });

  useEffect(() => {
    if (!cloud() || !userId) return undefined;
    let cancelled = false;
    Promise.all([repos.listInterestGenerators(), repos.listInterestRuns()])
      .then(([generators, runs]) => {
        if (cancelled) return;
        setInterestGenerators(generators || []);
        setInterestRuns(runs || []);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [userId]);

  useEffect(() => {
    if (!cloud() || !userId) return undefined;
    let cancelled = false;
    repos.listFeeLedgerAccounts()
      .then((rows) => {
        if (cancelled) return;
        // Solo lectura al iniciar: no inventar / upsert cuentas faltantes (403 para roles sin permiso).
        setFeeChartAccounts(resolveFeeChartAccounts(rows));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [userId]);

  useEffect(() => {
    if (!cloud() || !userId) return undefined;
    let cancelled = false;
    setFeePeriodsReady(false);
    repos.listFeePeriodClosures()
      .then((rows) => {
        if (cancelled) return;
        // Supabase es la fuente de verdad; el seed solo completa meses sin fila.
        setFeePeriods(resolveFeePeriods(rows || []));
        setFeePeriodsReady(true);
      })
      .catch(() => {
        // Sin lista de DB: no marcar ready. Evita auto-liquidar el seed Accessin como verdad.
        if (!cancelled) setFeePeriodsReady(false);
      });
    return () => { cancelled = true; };
  }, [userId]);

  const importMemberCollections = useCallback(async (built) => {
    const batch = built?.batch;
    if (!batch) return null;
    setMemberCollectionImports((prev) => [batch, ...(prev || [])]);
    return batch;
  }, []);

  const deleteMemberCollectionImport = useCallback((id) => {
    setMemberCollectionImports((prev) => (prev || []).map((b) => (
      b.id === id ? { ...b, status: 'deleted' } : b
    )));
  }, []);

  const upsertFeeChartAccountRecord = useCallback(async (input) => {
    const existing = feeChartAccounts.find((account) => account.id === input.id) || null;
    const draft = createFeeChartAccount({
      ...existing,
      ...input,
      id: existing?.id || input.id,
      createdAt: existing?.createdAt,
      source: existing?.source || input.source,
      balance: input.balance == null || input.balance === '' ? existing?.balance : input.balance,
    });
    const saved = cloud() ? await repos.upsertFeeLedgerAccount(draft) : draft;
    setFeeChartAccounts((prev) => upsertFeeChartAccount(prev, saved));
    return saved;
  }, [feeChartAccounts]);

  const deleteFeeChartAccountRecord = useCallback(async (id) => {
    if (cloud()) await repos.deactivateFeeLedgerAccount(id);
    setFeeChartAccounts((prev) => softDeleteFeeChartAccount(prev, id));
  }, []);

  const ledgerBackfillRef = useRef({ ids: null, done: false, running: false });

  const ensureProcessedFeeLedger = useCallback(async (members = []) => {
    const state = ledgerBackfillRef.current;
    if (state.done || state.running) return;
    if (!cloud() || !members?.length || !feeChartAccounts?.length || !feePeriods?.length) return;
    if (!state.ids) {
      state.ids = new Set(
        feePeriods.filter((period) => period.status === 'processed').map((period) => period.id),
      );
    }
    state.running = true;
    try {
      const months = new Set(await repos.listFeeLedgerMonths());
      const missing = feePeriods.filter((period) => (
        state.ids.has(period.id) && !months.has(periodMonthKey(period))
      ));
      const lines = missing.flatMap((period) => (
        feeChartAccounts.flatMap((account) => periodLedgerLines(account, members, period))
      ));
      if (lines.length) await repos.insertFeeLedgerLines(lines);
      state.done = true;
    } catch {
      state.running = false;
    }
  }, [feePeriods, feeChartAccounts]);

  const postFeeLedgerCharges = useCallback(async ({ charges = [], period, members = [] } = {}) => {
    const built = ledgerLinesFromCharges(
      feeChartAccounts,
      members,
      charges,
      { ...period, label: periodLabel(period) },
    );
    if (!built.lines.length) return built;
    if (cloud()) await repos.postFeeLedgerLines(built.lines);
    setFeeChartAccounts((prev) => prev.map((account) => {
      const add = built.deltas.get(account.id) || 0;
      if (!add) return account;
      return {
        ...account,
        balance: Math.round((Number(account.balance) + add) * 100) / 100,
      };
    }));
    return built;
  }, [feeChartAccounts]);

  /**
   * Pasa a Procesada todo Pendiente ya disponible (00 h) e imputa deudas.
   * Corre en el bootstrap del panel: no depende de abrir la pestaña Cuotas.
   */
  const ensurePromotePendingFeePeriods = useCallback(async ({
    members = [],
    setMembers = null,
  } = {}) => {
    // Incluir el día AR: si ayer no había nada que promover, hoy (availableAt) sí hay que reintentar.
    const dayKey = todayISODateAR();
    const pendingKey = `${dayKey}|${(feePeriods || [])
      .filter((period) => period.status === 'pending')
      .map((period) => `${period.id}:${period.availableAt || period.pack?.availableAt || ''}`)
      .join('|')}`;
    if (pendingKey === `${dayKey}|`) return null;
    const state = feePromoteRef.current;
    if (state.running || state.key === pendingKey) return null;
    const preview = promotePendingFeePeriods(feePeriods);
    if (!preview.promoted?.length) {
      state.key = pendingKey;
      return null;
    }
    state.running = true;
    try {
      const result = promotePendingFeePeriods(feePeriods);
      if (!result.promoted?.length) {
        state.key = pendingKey;
        return null;
      }
      const accepted = [];
      for (const period of result.promoted) {
        if (cloud()) {
          const saved = await persistFeePeriod(period);
          if (saved?._alreadyProcessed) continue;
          accepted.push(saved || period);
        } else {
          accepted.push(period);
        }
      }
      setFeePeriods(result.periods.map((row) => {
        const hit = accepted.find((p) => p.id === row.id);
        if (!hit) {
          // Cron/u otro cliente ya la procesó: alineá el estado local.
          const skipped = result.promoted.find((p) => p.id === row.id);
          return skipped ? { ...row, status: 'processed', processedAt: row.processedAt || new Date().toISOString() } : row;
        }
        const { _alreadyProcessed: _drop, ...clean } = hit;
        return { ...row, ...clean, status: 'processed' };
      }));
      if (!accepted.length) {
        state.key = pendingKey;
        return { promoted: [], periods: result.periods, deltas: [] };
      }
      const allCharges = accepted.flatMap((period) => (
        (period.pack?.charges || []).filter((row) => (Number(row.addAmount) || 0) > 0)
      ));
      const deltas = aggregateFeeChargeDeltas(allCharges);
      if (deltas.length) {
        if (cloud()) await repos.applyMemberBalanceDeltas(deltas);
        if (typeof setMembers === 'function') {
          setMembers((prev) => applyFeeChargeDeltasToMembers(prev, deltas));
        }
        for (const period of accepted) {
          const periodCharges = (period.pack?.charges || [])
            .filter((row) => (Number(row.addAmount) || 0) > 0);
          if (periodCharges.length) {
            await postFeeLedgerCharges({
              charges: periodCharges,
              period,
              members: members?.length ? members : undefined,
            });
          }
        }
      }
      state.key = pendingKey;
      return { ...result, promoted: accepted, deltas };
    } catch {
      return null;
    } finally {
      state.running = false;
    }
  }, [feePeriods, persistFeePeriod, postFeeLedgerCharges]);

  /**
   * Solo el día 1 (AR): genera la liquidación del mes si sigue en borrador.
   * Queda Pendiente; ensurePromotePendingFeePeriods imputa a las 00 h del día siguiente.
   * Sin catch-up: fuera del día 1 no inventa el mes.
   */
  const ensureAutoFeeLiquidation = useCallback(async ({
    members = [],
    tierCatalog = [],
    discounts: discountProp = null,
    actor = 'Automático · día 1',
  } = {}) => {
    if (!members?.length || !feePeriods?.length) return null;
    const iso = todayISODateAR();
    if (Number(iso.slice(8, 10)) !== 1) return null;
    const state = feeAutoRef.current;
    const runKey = `${iso}:${(feePeriods || []).map((p) => `${p.id}:${p.status}`).join(',')}`;
    if (state.running || state.key === runKey) return null;
    state.running = true;
    try {
      let discountRules = Array.isArray(discountProp) && discountProp.length
        ? discountProp
        : (discounts || []);
      if (cloud() && !discountRules.length) {
        try {
          const rows = await repos.listDiscountRules();
          if (Array.isArray(rows) && rows.length) {
            discountRules = rows;
            setDiscounts(rows);
            setRuntimeDiscountRules(rows);
          }
        } catch {
          /* best-effort: liquidar con runtime actual */
        }
      }
      const result = autoLiquidateFeePeriodOnMonthStart(
        feePeriods,
        members,
        new Date(),
        { by: actor, catchUp: false, discountRules },
      );
      if (!result.ran || !result.period) {
        state.key = runKey;
        return null;
      }
      const model = liquidationFromPeriod(result.period, { members, tierCatalog, discountRules });
      const generated = {
        ...result.period,
        amount: model.total,
        lines: model.rows,
        pack: {
          ...(result.period.pack || {}),
          total: model.total,
          concepts: model.rows.length ? model.rows.map((row) => ({
            id: row.identifier,
            label: row.name,
            holders: row.holders,
            amount: row.unit,
            total: row.total,
          })) : (result.period.pack?.concepts || []),
          charges: result.period.pack?.charges || result.pendingCharges || [],
        },
      };
      const saved = cloud() ? await persistFeePeriod(generated) : generated;
      const persisted = saved || generated;
      setFeePeriods((prev) => resolveFeePeriods(
        (result.periods || prev || []).map((item) => (
          item.id === persisted.id ? persisted : item
        )),
      ));
      state.key = runKey;
      return persisted;
    } catch {
      return null;
    } finally {
      state.running = false;
    }
  }, [feePeriods, persistFeePeriod, discounts]);

  /**
   * Reaplica Descuentos extras / bonificaciones al mes en curso (vigente).
   * Pendiente: corrige cargos antes de imputar. Procesada: ajusta saldos.
   */
  const ensureCurrentFeePeriodDiscounts = useCallback(async ({
    members = [],
    discounts: discountProp = null,
    setMembers = null,
    actor = 'Bonificaciones · mes vigente',
  } = {}) => {
    if (!members?.length || !feePeriods?.length) return null;
    const iso = todayISODateAR();
    const year = Number(iso.slice(0, 4));
    const month = Number(iso.slice(5, 7));
    const current = findFeePeriodForMonth(feePeriods, year, month);
    if (!current) return null;
    // Procesada: no reescribir fee_period_closures (trigger). Ajustes → nota de crédito/débito.
    if (current.status === 'processed') return null;

    let discountRules = Array.isArray(discountProp) && discountProp.length
      ? discountProp
      : (discounts || []);
    if (cloud() && !discountRules.length) {
      try {
        const rows = await repos.listDiscountRules();
        if (Array.isArray(rows) && rows.length) {
          discountRules = rows;
          setDiscounts(rows);
          setRuntimeDiscountRules(rows);
        }
      } catch {
        /* best-effort */
      }
    }
    if (!discountRules.length) return null;

    const refreshed = refreshFeePeriodWithDiscounts(
      current,
      members,
      { discountRules, by: actor },
      new Date(),
    );
    if (!refreshed.changed) return null;

    // Total canónico = suma de charges (ya con Descuentos extras). No pisar con el
    // recount de liquidación: con lines vacías recuenta titulares distinto al padrón cobrado.
    const charges = refreshed.period.pack?.charges || [];
    const chargeTotal = charges.reduce((sum, row) => sum + (Number(row.addAmount) || 0), 0);
    const stamped = {
      ...refreshed.period,
      amount: chargeTotal || refreshed.period.amount,
      pack: {
        ...(refreshed.period.pack || {}),
        total: chargeTotal || refreshed.period.pack?.total || refreshed.period.amount,
        charges,
      },
    };
    const saved = cloud() ? await persistFeePeriod(stamped) : stamped;
    const persisted = saved || stamped;
    setFeePeriods((prev) => resolveFeePeriods(
      (prev || []).map((item) => (item.id === persisted.id ? persisted : item)),
    ));
    if (refreshed.deltas?.length) {
      if (cloud()) await repos.applyMemberBalanceDeltas(refreshed.deltas);
      if (typeof setMembers === 'function') {
        setMembers((prev) => applyFeeChargeDeltasToMembers(prev, refreshed.deltas));
      }
    }
    return { period: persisted, deltas: refreshed.deltas || [], reason: refreshed.reason };
  }, [feePeriods, persistFeePeriod, discounts]);

  const upsertMemberAccountEntryRecord = useCallback((input) => {
    setMemberAccountEntries((prev) => upsertAccountEntry(prev, input));
  }, []);

  const deleteMemberAccountEntryRecord = useCallback((id) => {
    setMemberAccountEntries((prev) => softDeleteAccountEntry(prev, id));
  }, []);

  const recordAccountingReport = useCallback((record) => {
    setAccountingReports((prev) => prependAccountingReport(prev, record));
  }, []);

  const upsertUnidentifiedCollection = useCallback((item) => {
    const run = async () => {
      let nextItem = item;
      // Si ya se aplicó como cuota (Cobrar / match con recordDuesCollection), no duplicar asiento.
      if (item.status === 'matched' && !item.journalEntryId && !item.duesApplied) {
        try {
          const entry = buildUnidentifiedMatchEntry(item, chartOfAccounts);
          if (entry) {
            const savedEntry = await addPostedEntry(entry);
            nextItem = { ...item, journalEntryId: savedEntry?.id || entry.id };
          }
        } catch {
          /* no bloquear la identificación si el asiento falla */
        }
      }
      setUnidentifiedCollections((prev) => {
        const idx = prev.findIndex((x) => x.id === nextItem.id || x.id === item.id);
        if (idx === -1) return [nextItem, ...prev];
        const next = [...prev];
        next[idx] = nextItem;
        return next;
      });
      if (cloud()) {
        repos.upsertUnidentifiedCollection(nextItem).then((saved) => {
          setUnidentifiedCollections((prev) => {
            const withoutTemp = prev.filter((x) => x.id !== item.id && x.id !== nextItem.id && x.id !== saved.id);
            return [saved, ...withoutTemp];
          });
        }).catch(() => {});
      }
    };
    void run();
  }, [chartOfAccounts, addPostedEntry]);

  const upsertGaliciaDebit = useCallback((item) => {
    const run = async () => {
      let nextItem = item;
      if (item.status === 'settled' && !item.journalEntryId) {
        try {
          const entry = buildGaliciaSettledEntry(item, chartOfAccounts);
          if (entry) {
            const savedEntry = await addPostedEntry(entry);
            nextItem = { ...item, journalEntryId: savedEntry?.id || entry.id };
          }
        } catch {
          /* best-effort */
        }
      }
      setGaliciaDebits((prev) => {
        const idx = prev.findIndex((x) => x.id === nextItem.id || x.id === item.id);
        if (idx === -1) return [nextItem, ...prev];
        const next = [...prev];
        next[idx] = nextItem;
        return next;
      });
      if (cloud()) {
        repos.upsertGaliciaDebit(nextItem).then((saved) => {
          setGaliciaDebits((prev) => {
            const withoutTemp = prev.filter((x) => x.id !== item.id && x.id !== nextItem.id && x.id !== saved.id);
            return [saved, ...withoutTemp];
          });
        }).catch(() => {});
      }
    };
    void run();
  }, [chartOfAccounts, addPostedEntry]);

  const addFixedExpense = useCallback((item) => {
    setFixedExpenses((prev) => [item, ...prev]);
    if (cloud()) {
      repos.upsertFixedExpense(item).then((saved) => {
        setFixedExpenses((prev) => {
          const withoutTemp = prev.filter((x) => x.id !== item.id && x.id !== saved.id);
          return [saved, ...withoutTemp];
        });
      }).catch(() => {});
    }
  }, []);

  const toggleFixedExpense = useCallback((id) => {
    setFixedExpenses((prev) => {
      const next = prev.map((x) => (x.id === id ? { ...x, active: !x.active } : x));
      const target = next.find((x) => x.id === id);
      if (cloud() && target) repos.upsertFixedExpense(target).catch(() => {});
      return next;
    });
  }, []);

  const addFixedDiscount = useCallback(async (item) => {
    if (cloud()) {
      const saved = await repos.upsertFixedDiscount(item);
      setFixedDiscounts((prev) => {
        const withoutTemp = prev.filter((x) => x.id !== item.id && x.id !== saved.id);
        return [saved, ...withoutTemp];
      });
      return saved;
    }
    setFixedDiscounts((prev) => [item, ...prev]);
    return item;
  }, []);

  const toggleFixedDiscount = useCallback(async (id, reason) => {
    let target = null;
    setFixedDiscounts((prev) => {
      target = prev.find((x) => x.id === id) || null;
      return prev;
    });
    if (!target) return null;
    const nextItem = { ...target, active: !target.active, changeReason: reason };
    if (cloud()) {
      const saved = await repos.upsertFixedDiscount(nextItem);
      setFixedDiscounts((prev) => prev.map((x) => (x.id === id || x.id === saved.id ? saved : x)));
      return saved;
    }
    setFixedDiscounts((prev) => prev.map((x) => (x.id === id ? nextItem : x)));
    return nextItem;
  }, []);

  const upsertPaymentOrder = useCallback((item) => {
    const run = async () => {
      let nextItem = item;
      if (item.status === 'paid' && !item.journalEntryId) {
        try {
          const entry = buildPaymentOrderPaidEntry(item, chartOfAccounts);
          if (entry) {
            const savedEntry = await addPostedEntry(entry);
            nextItem = { ...item, journalEntryId: savedEntry?.id || entry.id };
          }
        } catch {
          /* best-effort */
        }
      }
      setPaymentOrders((prev) => {
        const idx = prev.findIndex((x) => x.id === nextItem.id || x.id === item.id);
        if (idx === -1) return [nextItem, ...prev];
        const next = [...prev];
        next[idx] = nextItem;
        return next;
      });
      if (cloud()) {
        repos.upsertPaymentOrder(nextItem).then((saved) => {
          setPaymentOrders((prev) => {
            const withoutTemp = prev.filter((x) => x.id !== item.id && x.id !== nextItem.id && x.id !== saved.id);
            return [saved, ...withoutTemp];
          });
        }).catch(() => {});
      }
    };
    void run();
  }, [chartOfAccounts, addPostedEntry]);

  const archivePaymentOrderRecord = useCallback(async (order) => {
    const effect = memberPaymentOrderDeleteEffect(order);
    if (cloud()) {
      await repos.archivePaymentOrder(order.id);
      if (effect.reversesBalance) {
        await repos.applyMemberBalanceDeltas([{
          memberId: effect.memberNumber,
          amount: effect.amount,
        }]);
      }
    }
    setPaymentOrders((prev) => prev.filter((row) => row.id !== order.id));
    return effect;
  }, []);

  const upsertChartAccount = useCallback(async (account) => {
    if (cloud()) {
      const saved = await repos.upsertChartAccount(account);
      setChartOfAccounts((prev) => {
        const without = prev.filter((a) => a.id !== account.id && a.id !== saved.id && a.code !== saved.code);
        return [...without, saved].sort((x, y) => String(x.code).localeCompare(String(y.code), 'es'));
      });
      return saved;
    }
    setChartOfAccounts((prev) => {
      const without = prev.filter((a) => a.id !== account.id && a.code !== account.code);
      return [...without, account].sort((x, y) => String(x.code).localeCompare(String(y.code), 'es'));
    });
    return account;
  }, []);

  const registerMemberToEvent = useCallback(
    async ({ eventId, memberId, guestsCount, guestName, paymentMethod = 'efectivo', kind = 'member', members = [] }) => {
      const event = clubEvents.find((e) => e.id === eventId);
      if (!event) throw new Error('Evento no encontrado.');
      const member = (members || []).find((m) => m.memberId === memberId)
        || { memberId, name: '', status: 'active' };

      let result;
      if (kind === 'guest') {
        result = enableGuestEventAccess({
          event,
          host: member,
          guestName,
          registrations: eventRegistrations,
          paymentMethod,
          chart: chartOfAccounts,
        });
      } else {
        if (Number(guestsCount) > 1) {
          if (event.capacity) {
            const used = countRegistrations(eventRegistrations, eventId);
            if (used + (Number(guestsCount) || 1) > event.capacity) {
              throw new Error('No hay cupos disponibles para este evento.');
            }
          }
          result = registerForEvent({
            event,
            memberId: member.memberId,
            memberName: member.name,
            guestsCount,
            guestName,
            kind: 'member',
            paymentMethod,
            chart: chartOfAccounts,
          });
        } else {
          result = enableMemberEventAccess({
            event,
            member,
            registrations: eventRegistrations,
            paymentMethod,
            chart: chartOfAccounts,
          });
        }
      }

      const { registration, journalEntry } = result;
      setEventRegistrations((prev) => [registration, ...prev]);
      if (journalEntry) {
        if (cloud()) {
          const saved = await repos.insertJournalEntry(journalEntry, { createdBy: userId });
          setJournalEntries((prev) => [saved, ...prev]);
        } else {
          setJournalEntries((prev) => [journalEntry, ...prev]);
        }
      }
      return registration;
    },
    [clubEvents, eventRegistrations, chartOfAccounts, setJournalEntries, userId]
  );

  const upsertFiscal = useCallback(async (item) => {
    if (cloud()) {
      const saved = await repos.upsertFiscalDocument(item);
      setFiscalDocuments((prev) => {
        const idx = prev.findIndex((row) => row.id === saved.id);
        if (idx === -1) return [saved, ...prev];
        const next = [...prev];
        next[idx] = saved;
        return next;
      });
      return saved;
    }
    setFiscalDocuments((prev) => {
      const idx = prev.findIndex((row) => row.id === item.id);
      if (idx === -1) return [item, ...prev];
      const next = [...prev];
      next[idx] = item;
      return next;
    });
    return item;
  }, []);

  const saveComprobante = useCallback(async (voucher, { postJournal = false } = {}) => {
    let next = voucher;
    if (postJournal && !voucher.journalEntryId) {
      const entry = journalForComprobante(voucher, ensureTaxAccounts(chartOfAccounts));
      const savedEntry = await addPostedEntry(entry);
      next = { ...voucher, journalEntryId: savedEntry.id };
    }
    return upsertFiscal(next);
  }, [addPostedEntry, chartOfAccounts, upsertFiscal]);

  const voidComprobanteRecord = useCallback(async (voucher) => {
    return upsertFiscal({ ...voucher, status: 'void', updatedAt: new Date().toISOString() });
  }, [upsertFiscal]);

  const saveFiscalProfile = useCallback(async (profile) => {
    return upsertFiscal({ ...DEFAULT_FISCAL_PROFILE, ...profile, id: 'perfil-fiscal', docKind: 'perfil' });
  }, [upsertFiscal]);

  const saveLiquidacion = useCallback(async (liquidation) => {
    return upsertFiscal(liquidation);
  }, [upsertFiscal]);

  const postLiquidacion = useCallback(async (liquidation) => {
    const entry = journalForLiquidacion(liquidation, ensureTaxAccounts(chartOfAccounts));
    const savedEntry = await addPostedEntry(entry);
    return upsertFiscal({
      ...liquidation,
      status: 'closed',
      journalEntryId: savedEntry.id,
      updatedAt: new Date().toISOString(),
    });
  }, [addPostedEntry, chartOfAccounts, upsertFiscal]);

  const payLiquidacion = useCallback(async (liquidation, paymentAccountId) => {
    const entry = journalForTaxPayment(liquidation, ensureTaxAccounts(chartOfAccounts), paymentAccountId);
    const savedEntry = await addPostedEntry(entry);
    return upsertFiscal({
      ...liquidation,
      status: 'paid',
      paymentJournalEntryId: savedEntry.id,
      updatedAt: new Date().toISOString(),
    });
  }, [addPostedEntry, chartOfAccounts, upsertFiscal]);

  const revokeEventRegistration = useCallback((registrationId) => {
    setEventRegistrations((prev) => revokeEventRegistrationDomain(prev, registrationId));
  }, []);

  /** Venta de lugares en una zona: en la nube decide el servidor (cupo, importe, asiento y caja). */
  const sellZoneSeats = useCallback(async ({ requestId, eventId, zoneId, titular, quantity, table = null, tenders = [], total }) => {
    const event = clubEvents.find((e) => e.id === eventId);
    const zone = event?.zones?.find((z) => z.id === zoneId);
    let sale;
    if (cloud()) {
      sale = await repos.sellFiestaTickets({
        requestId, eventId, zoneId, titularId: titular.id, quantity, table, tenders, total,
      });
    } else {
      const check = evaluateTicketSale({ event, zone, titular, quantity, table, registrations: eventRegistrations });
      if (!check.canSell) throw new Error(check.blockers[0]);
      sale = createLocalTicketSale({ event, zone, titular, quantity, tables: check.tables, tenders });
    }
    const withNames = { ...sale, memberName: sale.memberName || titular.name, memberNumber: sale.memberNumber || titular.memberId };
    setEventRegistrations((prev) => [withNames, ...prev.filter((r) => r.id !== withNames.id)]);
    return withNames;
  }, [clubEvents, eventRegistrations]);

  const voidZoneSale = useCallback(async (registrationId, reason) => {
    const why = String(reason || '').trim();
    if (why.length < 5) throw new Error('Indicá el motivo de la anulación.');
    if (cloud()) {
      const saved = await repos.voidFiestaSale(registrationId, why);
      setEventRegistrations((prev) => prev.map((r) => (r.id === saved.id ? { ...r, ...saved, memberName: r.memberName } : r)));
      return saved;
    }
    setEventRegistrations((prev) => prev.map((r) => (r.id === registrationId
      ? { ...r, status: 'revoked', revokedAt: new Date().toISOString(), revokeReason: why, paymentStatus: r.amountPaid > 0 ? 'refunded' : r.paymentStatus }
      : r)));
    return null;
  }, []);

  const comprobantes = useMemo(
    () => fiscalDocuments.filter((row) => row.docKind === 'comprobante'),
    [fiscalDocuments],
  );
  const liquidaciones = useMemo(
    () => fiscalDocuments.filter((row) => row.docKind === 'liquidacion'),
    [fiscalDocuments],
  );
  const perfilFiscal = useMemo(
    () => fiscalDocuments.find((row) => row.docKind === 'perfil') || DEFAULT_FISCAL_PROFILE,
    [fiscalDocuments],
  );
  const poolDayCashOpen = useMemo(() => (
    cloud()
      ? cloudPoolDayCashOpen
      : isPoolDayCashOpen(cashSessions, cashRegisters)
  ), [cloudPoolDayCashOpen, cashSessions, cashRegisters]);

  return {
    chartOfAccounts,
    setChartOfAccounts,
    upsertChartAccount,
    cashRegisters,
    cashSessions,
    cashMovements,
    accessinCashMovements,
    accessinCheques,
    accessinCobranzas,
    accessinSupplierPayments,
    accessinBankAccounts,
    interestGenerators,
    interestRuns,
    discounts,
    feeExpenses,
    feePeriods,
    feePeriodsReady,
    memberCollectionImports,
    feeChartAccounts,
    memberAccountEntries,
    accountingReports,
    expenses,
    suppliers,
    retenciones,
    comprobantes,
    liquidaciones,
    perfilFiscal,
    saveComprobante,
    voidComprobanteRecord,
    saveFiscalProfile,
    saveLiquidacion,
    postLiquidacion,
    payLiquidacion,
    supplierPaymentImports,
    expenseImports,
    supplierEntries,
    otherIncomes,
    unidentifiedCollections,
    galiciaDebits,
    fixedExpenses,
    fixedDiscounts,
    paymentOrders,
    alerts,
    alertAcks,
    clubEvents,
    eventRegistrations,
    concessions,
    canonPayments,
    applyErpHydration,
    addPostedEntry,
    openRegister,
    closeRegister,
    addCashMovement,
    recordPoolCanon,
    recordPoolSeasonSale,
    recordPoolGuestSale,
    openPoolDayCash,
    refreshPoolDayCash,
    poolDayCashOpen,
    transferCash,
    submitExpense,
    setExpenseApproved,
    setExpenseRejected,
    setExpensePaid,
    upsertSupplier,
    toggleSupplierStatus,
    upsertRetencion,
    importSupplierPayments,
    importExpenses,
    createSupplierEntry,
    createOtherIncomeRecord,
    upsertAccessinBankAccount,
    deleteAccessinBankAccount,
    addAccessinBankAccountEntry,
    upsertInterestGeneratorRecord,
    deleteInterestGeneratorRecord,
    recordInterestRun,
    cancelInterestRunRecord,
    upsertDiscountRecord,
    deleteDiscountRecord,
    upsertFeeExpenseRecord,
    deleteFeeExpenseRecord,
    setFeePeriodsList,
    persistFeePeriod,
    reopenProcessedFeePeriod,
    applyMemberBalanceDeltas,
    importMemberCollections,
    deleteMemberCollectionImport,
    upsertFeeChartAccountRecord,
    deleteFeeChartAccountRecord,
    postFeeLedgerCharges,
    ensureProcessedFeeLedger,
    ensurePromotePendingFeePeriods,
    ensureAutoFeeLiquidation,
    ensureCurrentFeePeriodDiscounts,
    upsertMemberAccountEntryRecord,
    deleteMemberAccountEntryRecord,
    recordAccountingReport,
    upsertUnidentifiedCollection,
    upsertGaliciaDebit,
    addFixedExpense,
    toggleFixedExpense,
    addFixedDiscount,
    toggleFixedDiscount,
    upsertPaymentOrder,
    archivePaymentOrderRecord,
    publishAlert,
    deactivateAlert,
    ackAlert,
    addClubEvent,
    saveEventZones,
    sellZoneSeats,
    voidZoneSale,
    registerMemberToEvent,
    revokeEventRegistration,
    upsertConcession,
    renewConcessionContract,
    setConcessionStatus,
    toggleConcessionChecklist,
    addDocToConcession,
    removeDocFromConcession,
    recordCanonPayment,
  };
}
