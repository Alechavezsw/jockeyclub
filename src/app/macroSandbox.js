// Sólo el lanzador local instala el middleware de homologación.
export const macroSandboxEnabled = import.meta.env.DEV && import.meta.env.CONNECT_MACRO_TEST === true;
export const macroSandboxPath = macroSandboxEnabled ? '/pruebas/macro' : undefined;
