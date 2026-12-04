/** Roles operativos del club y matriz de permisos. */

export const ROLES = {
  member: 'member',
  teacher: 'teacher',
  staff: 'staff',
  hr: 'hr',
  admin_employee: 'admin_employee',
  gate_operator: 'gate_operator',
  pool_operator: 'pool_operator',
  cashier: 'cashier',
  accountant: 'accountant',
  admin: 'admin',
  superadmin: 'superadmin',
};

export const ROLE_LABELS = {
  member: 'Socio',
  teacher: 'Profesor',
  staff: 'Personal',
  hr: 'Recursos humanos',
  admin_employee: 'Empleado de administración',
  gate_operator: 'Operador de portería',
  pool_operator: 'Operario de pileta',
  cashier: 'Cajero',
  accountant: 'Contador',
  admin: 'Administrador',
  superadmin: 'Superadministrador',
};

/** Todos los roles asignables en el portal. */
export const PORTAL_ROLE_OPTIONS = [
  'member',
  'teacher',
  'staff',
  'hr',
  'admin_employee',
  'gate_operator',
  'pool_operator',
  'cashier',
  'accountant',
  'admin',
  'superadmin',
];

/** Cargos / títulos institucionales (pueden coexistir con roles de sistema). */
export const TITLE_ROLE_OPTIONS = [
  { key: 'presidente', label: 'Presidente' },
  { key: 'vicepresidente', label: 'Vicepresidente' },
  { key: 'secretario', label: 'Secretario' },
  { key: 'tesorero', label: 'Tesorero' },
  { key: 'vocal', label: 'Vocal' },
  { key: 'socio_titular', label: 'Socio titular' },
  { key: 'socio_adherente', label: 'Socio adherente' },
];

const ROLE_RANK = {
  superadmin: 60,
  admin: 50,
  accountant: 40,
  cashier: 32,
  gate_operator: 31,
  pool_operator: 30,
  admin_employee: 25,
  hr: 23,
  staff: 20,
  teacher: 15,
  member: 10,
};

export function roleRank(roleKey) {
  return ROLE_RANK[String(roleKey || '').toLowerCase()] || 0;
}

/** Deriva el rol operativo primario (mayor privilegio) desde una lista. */
export function primaryRoleFromList(roles = []) {
  const keys = (roles || [])
    .map((r) => (typeof r === 'string' ? r : r?.roleKey || r?.key))
    .filter(Boolean);
  if (!keys.length) return 'member';
  return keys.reduce((best, key) => (roleRank(key) > roleRank(best) ? key : best), keys[0]);
}

export function hasRoleInList(roles = [], roleKey) {
  const want = String(roleKey || '').toLowerCase();
  return (roles || []).some((r) => {
    const key = String(typeof r === 'string' ? r : r?.roleKey || r?.key || '').toLowerCase();
    return key === want;
  });
}

/** Roles que administran el portal (no el padrón de socios). */
export const SYSTEM_ADMIN_ROLES = ['admin', 'superadmin'];

function collectRoleKeys(roleOrRolesOrProfile) {
  if (!roleOrRolesOrProfile) return [];
  if (typeof roleOrRolesOrProfile === 'string') return [roleOrRolesOrProfile];
  if (Array.isArray(roleOrRolesOrProfile)) {
    return roleOrRolesOrProfile.map((r) => (typeof r === 'string' ? r : r?.roleKey || r?.key)).filter(Boolean);
  }
  const keys = collectRoleKeys(roleOrRolesOrProfile.roles);
  if (roleOrRolesOrProfile.role) keys.push(roleOrRolesOrProfile.role);
  return keys;
}

/** Admin / superadmin. Un socio solo califica si también tiene uno de esos roles. */
export function hasSystemAdminRole(roleOrRolesOrProfile) {
  return collectRoleKeys(roleOrRolesOrProfile).some((key) => (
    SYSTEM_ADMIN_ROLES.includes(String(key || '').toLowerCase())
  ));
}

/** Pestañas del panel: el superadmin ve el set completo. */
export const ALL_ADMIN_TABS = [
  'dashboard',
  'jev',
  'members',
  'dues',
  'subscriptions',
  'bookings',
  'disciplines',
  'pool',
  'colonia',
  'access',
  'gate_income',
  'concessions',
  'accounting',
  'books',
  'informes',
  'caja',
  'operation',
  'staff',
  'teachers',
  'events',
  'alerts',
  'claims',
  'messaging',
  'news',
  'reports',
  'surveys',
  'system',
  'settings',
  'migration',
];

/** Subpestañas del módulo Libros (partida doble), aparte de Contabilidad general. */
export const ACCOUNTING_BOOK_SUBTABS = ['diary', 'mayor', 'create'];
export const ACCOUNTING_BOOK_SUBTAB_SET = new Set(ACCOUNTING_BOOK_SUBTABS);

export function isAccountingBookSubtab(subTab) {
  return ACCOUNTING_BOOK_SUBTAB_SET.has(String(subTab || ''));
}

/** Subpestañas del módulo Informes (balances, resultados, reportes). */
export const ACCOUNTING_REPORT_SUBTABS = [
  'balance',
  'balance_monthly',
  'balance_summary',
  'balance_liquidation',
  'balance_patrimonial',
  'results',
  'charts',
  'acct_reports',
];
export const ACCOUNTING_REPORT_SUBTAB_SET = new Set(ACCOUNTING_REPORT_SUBTABS);

export function isAccountingReportSubtab(subTab) {
  return ACCOUNTING_REPORT_SUBTAB_SET.has(String(subTab || ''));
}

/** Subpestañas del módulo Operación (tesorería), aparte de Contabilidad general. */
export const ACCOUNTING_TREASURY_SUBTABS = [
  'colonia',
  'cash', 'expenses', 'suppliers', 'retenciones', 'other_incomes', 'interest_generators',
  'unidentified', 'galicia', 'prisma', 'debit_moves', 'fixed_expenses', 'balances', 'payment_orders',
  'credit_purchases',
];
export const ACCOUNTING_TREASURY_SUBTAB_SET = new Set(ACCOUNTING_TREASURY_SUBTABS);

export function isAccountingTreasurySubtab(subTab) {
  return ACCOUNTING_TREASURY_SUBTAB_SET.has(String(subTab || ''));
}

/** Pestañas del administrador sin contabilidad, libros, informes, caja ni operación. Los débitos se suman aparte. */
const ADMIN_TABS_NO_ACCOUNTING = ALL_ADMIN_TABS.filter(
  (t) => t !== 'accounting' && t !== 'books' && t !== 'informes' && t !== 'caja' && t !== 'operation',
);

/** Subpestañas del módulo Caja (efectivo / otros ingresos), aparte de Operación. */
export const ACCOUNTING_CAJA_SUBTABS = ['cash', 'other_incomes'];
export const ACCOUNTING_CAJA_SUBTAB_SET = new Set(ACCOUNTING_CAJA_SUBTABS);

export function isAccountingCajaSubtab(subTab) {
  return ACCOUNTING_CAJA_SUBTAB_SET.has(String(subTab || ''));
}

/**
 * Mostrador del club: padrón, saldos y atención.
 * El empleado de administración suma los débitos y la liquidación de cuotas. Pileta no.
 */
const FRONT_DESK_TABS = [
  'dashboard',
  'jev',
  'members',
  'dues',
  'subscriptions',
  'bookings',
  'pool',
  'colonia',
  'teachers',
  'events',
  'alerts',
  'claims',
  'messaging',
  'news',
  'surveys',
];

export function isSuperAdmin(roleOrRoles) {
  if (Array.isArray(roleOrRoles)) return hasRoleInList(roleOrRoles, 'superadmin');
  return roleOrRoles === 'superadmin';
}

/** Solo el superadministrador puede crear/editar perfiles de usuarios del portal. */
export function canManageProfiles(roleOrRoles) {
  return isSuperAdmin(roleOrRoles);
}

/** Admin y superadmin pueden gestionar profesores (alta, disciplinas, claves). */
export function canManageTeachers(roleOrRoles) {
  if (Array.isArray(roleOrRoles)) {
    return hasRoleInList(roleOrRoles, 'superadmin') || hasRoleInList(roleOrRoles, 'admin');
  }
  return roleOrRoles === 'superadmin' || roleOrRoles === 'admin';
}

const OPS_ROLES = [
  'staff',
  'hr',
  'admin_employee',
  'gate_operator',
  'pool_operator',
  'cashier',
  'accountant',
  'admin',
  'superadmin',
  'teacher',
];

/** Quién puede entrar al panel de administración. */
export function canAccessAdmin(role) {
  return OPS_ROLES.includes(role);
}

/** Quién puede usar la página móvil de Control QR / molinete. */
export function canAccessQrGate(role) {
  return ['staff', 'cashier', 'gate_operator', 'admin', 'superadmin'].includes(role);
}

/** Quién puede usar la página de pileta (`/pileta`). */
export function canAccessPool(role) {
  return allowedAdminTabs(role).includes('pool');
}

/** Operación → Colonia: admin, contador, empleado admin, caja; profesor solo asistencia. */
export function canAccessColonia(roleOrRoles) {
  const keys = collectRoleKeys(roleOrRoles).map((key) => String(key || '').toLowerCase());
  if (keys.some((key) => ['superadmin', 'admin', 'accountant', 'admin_employee', 'cashier', 'teacher', 'staff'].includes(key))) {
    return true;
  }
  return allowedAccountingSubtabsForRoles(roleOrRoles).includes('colonia');
}

/** Ver montos / cargos / reportes financieros de Colonia. */
export function canViewColoniaFinance(roleOrRoles) {
  return canCollectColonia(roleOrRoles)
    || collectRoleKeys(roleOrRoles).map((key) => String(key || '').toLowerCase())
      .some((key) => ['superadmin', 'admin', 'accountant', 'admin_employee'].includes(key));
}

/** Datos de salud de menores (alergias / medicación): solo operación administrativa. */
export function canManageColoniaHealth(roleOrRoles) {
  const keys = collectRoleKeys(roleOrRoles).map((key) => String(key || '').toLowerCase());
  return keys.some((key) => ['superadmin', 'admin', 'admin_employee'].includes(key));
}

/** Cobrar Colonia (mostrador): no implica ver datos médicos ni liquidar cuota. */
export function canCollectColonia(roleOrRoles) {
  const keys = collectRoleKeys(roleOrRoles).map((key) => String(key || '').toLowerCase());
  return keys.some((key) => ['superadmin', 'admin', 'accountant', 'cashier'].includes(key));
}

/** Asistencia Colonia: no implica cobrar ni cambiar tarifas. */
export function canAttendColonia(roleOrRoles) {
  if (canAccessColonia(roleOrRoles)) return true;
  const keys = collectRoleKeys(roleOrRoles).map((key) => String(key || '').toLowerCase());
  return keys.some((key) => ['teacher', 'staff', 'pool_operator'].includes(key));
}

/** Quién puede tomar asistencia de disciplinas. */
export function canTakeAttendance(role) {
  return ['teacher', 'staff', 'admin', 'superadmin'].includes(role);
}

/** Quién puede usar Concesiones en el panel (`/panel/concessions`). */
export function canAccessConcessions(role) {
  return ['admin', 'superadmin', 'accountant'].includes(role);
}

/** Tabs del AdminView permitidos por rol. */
export function allowedAdminTabs(role) {
  // Superadministrador: acceso absoluto a todas las funciones del panel.
  if (role === 'superadmin') {
    return [...ALL_ADMIN_TABS];
  }
  // Administrador: opera el club, más caja y contabilidad (misma vista que el contador).
  if (role === 'admin') {
    return [...ADMIN_TABS_NO_ACCOUNTING, 'accounting', 'books', 'informes', 'caja', 'operation'];
  }
  if (role === 'accountant') {
    return ['dashboard', 'jev', 'dues', 'subscriptions', 'concessions', 'colonia', 'accounting', 'books', 'informes', 'caja', 'operation', 'reports', 'events'];
  }
  // Operador de portería: solo el molinete. No entra al panel.
  if (role === 'gate_operator') {
    return ['access'];
  }
  if (role === 'cashier') {
    return ['dashboard', 'jev', 'members', 'dues', 'subscriptions', 'colonia', 'access', 'gate_income', 'caja', 'operation', 'events'];
  }
  // Empleado de administración: el mostrador, más los débitos. Pileta no arma archivos.
  if (role === 'admin_employee') {
    return [...FRONT_DESK_TABS, 'operation'];
  }
  if (role === 'pool_operator') {
    return [...FRONT_DESK_TABS];
  }
  // Recursos humanos: personal y novedades RR.HH.
  if (role === 'hr') {
    return ['dashboard', 'staff', 'alerts'];
  }
  if (role === 'staff') {
    return ['dashboard', 'jev', 'bookings', 'disciplines', 'pool', 'colonia', 'access', 'staff', 'events', 'alerts', 'claims', 'news', 'operation'];
  }
  // Profesor: asistencia de Colonia.
  if (role === 'teacher') {
    return ['colonia'];
  }
  return [];
}

/** Une permisos de todos los roles activos (multi-rol). */
export function allowedAdminTabsForRoles(rolesOrPrimary) {
  if (!Array.isArray(rolesOrPrimary)) {
    return allowedAdminTabs(rolesOrPrimary);
  }
  const keys = rolesOrPrimary
    .map((r) => (typeof r === 'string' ? r : r?.roleKey || r?.key))
    .filter(Boolean)
    .map((k) => String(k).toLowerCase());
  if (keys.includes('superadmin')) return [...ALL_ADMIN_TABS];
  const allowed = new Set();
  keys.forEach((key) => {
    allowedAdminTabs(key).forEach((tab) => allowed.add(tab));
  });
  return ALL_ADMIN_TABS.filter((tab) => allowed.has(tab));
}

export function allowedAccountingSubtabsForRoles(rolesOrPrimary) {
  if (!Array.isArray(rolesOrPrimary)) {
    return allowedAccountingSubtabs(rolesOrPrimary);
  }
  const keys = rolesOrPrimary
    .map((r) => (typeof r === 'string' ? r : r?.roleKey || r?.key))
    .filter(Boolean)
    .map((k) => String(k).toLowerCase());
  if (keys.includes('superadmin') || keys.includes('accountant') || keys.includes('admin')) {
    return allowedAccountingSubtabs('superadmin');
  }
  const allowed = new Set();
  keys.forEach((key) => {
    allowedAccountingSubtabs(key).forEach((tab) => allowed.add(tab));
  });
  return allowedAccountingSubtabs('superadmin').filter((tab) => allowed.has(tab));
}

/** Subpestañas de Contabilidad por rol. */
export function allowedAccountingSubtabs(role) {
  if (role === 'superadmin' || role === 'accountant' || role === 'admin') {
    return [
      'diary', 'mayor', 'create', 'balance', 'balance_monthly', 'balance_summary', 'balance_liquidation', 'balance_patrimonial', 'results', 'charts', 'acct_reports', 'libre_deuda', 'family_balances', 'member_discounts', 'bonificaciones', 'siap', 'impuestos', 'plan',
      'colonia',
      'cash', 'expenses', 'suppliers', 'retenciones', 'other_incomes', 'interest_generators',
      'unidentified', 'galicia', 'prisma', 'debit_moves', 'fixed_expenses', 'balances', 'payment_orders',
      'credit_purchases',
    ];
  }
  // Empleado de administración: débitos + Colonia (inscripciones / asistencia).
  if (role === 'admin_employee') {
    return ['colonia', 'prisma', 'galicia', 'debit_moves'];
  }
  if (role === 'cashier') {
    // Caja + cobranza Colonia (sin ampliar gastos/proveedores).
    return ['colonia', 'cash', 'other_incomes'];
  }
  if (role === 'gate_operator') {
    return [];
  }
  if (role === 'teacher' || role === 'staff') {
    return ['colonia'];
  }
  return [];
}

/** Liquidar períodos de cuotas: superadministrador, contador y administración. */
export function canLiquidateDues(roleOrRoles) {
  const keys = (Array.isArray(roleOrRoles) ? roleOrRoles : [roleOrRoles])
    .map((role) => (typeof role === 'string' ? role : role?.roleKey || role?.key))
    .filter(Boolean)
    .map((key) => String(key).toLowerCase());
  return keys.includes('superadmin')
    || keys.includes('accountant')
    || keys.includes('admin')
    || keys.includes('admin_employee');
}

/**
 * Escritura real a fee_period_closures / fee_ledger_*: la RLS exige dues.liquidate
 * (solo superadmin y contador). Admin ve Cuotas pero no puede persistir el cierre.
 */
export function canPersistFeePeriodClosures(roleOrRolesOrProfile) {
  const keys = collectRoleKeys(roleOrRolesOrProfile).map((key) => String(key || '').toLowerCase());
  return keys.includes('superadmin') || keys.includes('accountant');
}

/** Generar / anular intereses sobre saldos: contador y superadmin. La base exige dues.liquidate. */
export function canGenerateInterestRuns(roleOrRolesOrProfile) {
  return canPersistFeePeriodClosures(roleOrRolesOrProfile);
}

/** Cambiar montos de categorías en el armado de liquidación: solo superadmin. */
export function canEditFeePackAmounts(roleOrRoles) {
  return isSuperAdmin(roleOrRoles);
}

/** El recargo se cobra siempre. Nadie lo perdona en el mostrador. */
export function canWaiveDuesSurcharge() {
  return false;
}

/** Anular un cobro, con motivo: caja, tesorería, contador y superadmin. */
export function canVoidDuesPayment(roleOrRolesOrProfile) {
  const keys = collectRoleKeys(roleOrRolesOrProfile).map((key) => String(key || '').toLowerCase());
  return keys.includes('cashier')
    || keys.includes('tesorero')
    || keys.includes('accountant')
    || keys.includes('superadmin');
}

/** Reabrir una liquidación ya generada: solo superadmin. La base lo exige en reopen_fee_period. */
export function canReopenFeePeriod(roleOrRolesOrProfile) {
  const keys = collectRoleKeys(roleOrRolesOrProfile).map((key) => String(key || '').toLowerCase());
  return keys.includes('superadmin');
}

/** Número de tarjeta completo: solo contabilidad y superadmin. */
export function canReadMemberCards(roleOrRolesOrProfile) {
  const keys = collectRoleKeys(roleOrRolesOrProfile).map((key) => String(key || '').toLowerCase());
  return keys.includes('superadmin') || keys.includes('accountant');
}

/**
 * Crear o revocar un acuerdo de deuda histórica congelada.
 * Caja y el portal no pueden. La base lo exige en authorize_frozen_dues_agreement.
 */
export function canManageFrozenDuesAgreement(roleOrRolesOrProfile) {
  const keys = collectRoleKeys(roleOrRolesOrProfile).map((key) => String(key || '').toLowerCase());
  return keys.includes('superadmin') || keys.includes('admin') || keys.includes('accountant');
}

/** Ajustar el saldo a mano: solo superadmin o contador. La base lo exige en post_member_dues_delta. */
export function canAdjustMemberBalance(roleOrRolesOrProfile) {
  const keys = collectRoleKeys(roleOrRolesOrProfile).map((key) => String(key || '').toLowerCase());
  return keys.includes('superadmin') || keys.includes('accountant');
}

/** Antedatar un cobro (paidAt anterior): solo superadmin o contador, con motivo. La base lo exige en registrar_cobro. */
export function canBackdateDuesPayment(roleOrRolesOrProfile) {
  const keys = collectRoleKeys(roleOrRolesOrProfile).map((key) => String(key || '').toLowerCase());
  return keys.includes('superadmin') || keys.includes('accountant');
}

/** Pasar un socio a vitalicio, fundador o comisión: solo superadmin. La base lo exige en eximir_cuota_socio. */
export function canExemptMemberDues(roleOrRolesOrProfile) {
  const keys = collectRoleKeys(roleOrRolesOrProfile).map((key) => String(key || '').toLowerCase());
  return keys.includes('superadmin');
}

/** Quitar un recargo ya cobrado: solo superadmin. La base lo exige en quitar_recargo_cuota. */
export function canRemoveDuesSurcharge(roleOrRolesOrProfile) {
  const keys = collectRoleKeys(roleOrRolesOrProfile).map((key) => String(key || '').toLowerCase());
  return keys.includes('superadmin');
}

/** Cambio de titularidad del grupo: administración o superadministrador. */
export function canChangeHouseholdTitularidad(roleOrRolesOrProfile) {
  return hasSystemAdminRole(roleOrRolesOrProfile);
}

/** Buscar y reincorporar inactivos: administración, superadministrador y empleado de administración. */
export function canOperateInactiveReinstatement(roleOrRolesOrProfile) {
  return canManageMembers(roleOrRolesOrProfile);
}

/** Editar ficha / padrón: administrador, superadministrador y empleado de administración. */
export function canManageMembers(roleOrRoles) {
  const keys = collectRoleKeys(roleOrRoles).map((key) => String(key || '').toLowerCase());
  return keys.includes('admin')
    || keys.includes('superadmin')
    || keys.includes('admin_employee');
}

/**
 * Entregar acceso del portal a un socio (alta de usuario member / reset clave).
 * Cualquier rol de staff del panel: administración, caja, portería, pileta, etc.
 */
export function canDeliverMemberAccess(roleOrRoles) {
  if (canManageMembers(roleOrRoles)) return true;
  const keys = collectRoleKeys(roleOrRoles).map((key) => String(key || '').toLowerCase());
  return keys.some((key) => (
    key === 'admin_employee'
    || key === 'cashier'
    || key === 'accountant'
    || key === 'gate_operator'
    || key === 'pool_operator'
    || key === 'staff'
    || key === 'hr'
    || key === 'tesorero'
  ));
}

/** Cobrar cuota en la ficha: caja, portería, pileta, contador y administración. */
export function canCollectDues(roleOrRoles) {
  if (canManageMembers(roleOrRoles)) return true;
  const keys = collectRoleKeys(roleOrRoles).map((key) => String(key || '').toLowerCase());
  return keys.some((key) => (
    key === 'cashier'
    || key === 'accountant'
    || key === 'gate_operator'
    || key === 'pool_operator'
    || key === 'admin_employee'
    || key === 'tesorero'
  ));
}

/**
 * Escribir ficha al cobrar o cargar apto/canon: no implica editar padrón.
 * Alta / baja / editar datos siguen en canManageMembers.
 */
export function canWriteMemberLedger(roleOrRoles) {
  if (canCollectDues(roleOrRoles)) return true;
  return collectRoleKeys(roleOrRoles).some((key) => canAccessPool(String(key || '').toLowerCase()));
}

export function canPostJournal(role) {
  return ['cashier', 'gate_operator', 'pool_operator', 'accountant', 'admin', 'superadmin'].includes(role);
}

export function navItemsForRole(role, {
  membersCanViewCurrentAccounts = true,
  poolGuest = false,
  activityGuest = false,
} = {}) {
  if (role === 'member') {
    const limited = poolGuest || activityGuest;
    const items = limited
      ? [
        { id: 'dashboard', label: 'Inicio', shortLabel: 'Inicio' },
        { id: 'payments', label: 'Mi cuenta', shortLabel: 'Cuenta' },
        { id: 'colonia', label: 'Colonia', shortLabel: 'Colonia' },
        { id: 'news', label: 'Novedades', shortLabel: 'Novedades' },
      ]
      : [
        { id: 'dashboard', label: 'Inicio', shortLabel: 'Inicio' },
        { id: 'reservations', label: 'Reservas', shortLabel: 'Reservas' },
        { id: 'payments', label: 'Mi cuenta', shortLabel: 'Cuenta' },
        { id: 'colonia', label: 'Colonia', shortLabel: 'Colonia' },
        { id: 'news', label: 'Novedades', shortLabel: 'Novedades' },
      ];
    if (!membersCanViewCurrentAccounts) {
      return items.filter((item) => item.id !== 'payments');
    }
    return items;
  }
  if (role === 'teacher') {
    return [
      { id: 'attendance', label: 'Asistencia' },
    ];
  }
  // Roles operativos: navegan por las pestañas del panel (/panel/:tab), no por este menú.
  return [];
}

/** Cabecera del panel operativo según rol. */
export const ROLE_PANEL_META = {
  admin: {
    title: 'Administración',
    subtitle: 'Operaciones, socios, caja y contabilidad del club',
  },
  superadmin: {
    title: 'Superadministración',
    subtitle: 'Acceso total al sistema y gestión de perfiles de usuario',
  },
  accountant: {
    title: 'Contabilidad',
    subtitle: 'Libro diario, mayores, balances y reportes',
  },
  cashier: {
    title: 'Caja',
    subtitle: 'Padrón, saldos y arqueo',
  },
  gate_operator: {
    title: 'Portería',
    subtitle: 'Molinete',
  },
  pool_operator: {
    title: 'Pileta',
    subtitle: 'Puerta de pileta y cobro del canon',
  },
  admin_employee: {
    title: 'Administración',
    subtitle: 'Padrón, saldos y atención al socio',
  },
  hr: {
    title: 'Recursos humanos',
    subtitle: 'Personal, novedades y legajos',
  },
  staff: {
    title: 'Operaciones',
    subtitle: 'Reservas, reclamos, personal y eventos',
  },
  teacher: {
    title: 'Profesores',
    subtitle: 'Asistencia y estado de cuota de alumnos',
  },
};

/**
 * Nombre corto para saludos en UI.
 * Evita cargos institucionales (“Comisión”, “Tesorería”…) y usa el rol.
 */
export function sessionGreetLabel(fullName = '', role = '') {
  const name = String(fullName).trim();
  const first = name.split(/\s+/)[0] || '';
  if (!first || /^(comisi[oó]n|tesorer[ií]a|secretar[ií]a|administraci[oó]n|jockey|personal|caja)/i.test(first)) {
    return ROLE_LABELS[role] || 'equipo';
  }
  return first;
}
