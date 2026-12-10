// El nombre guardado en la pantalla no prueba que el teléfono aún tenga sesión.
export async function readGateSession(auth, operatorId, refresh = false) {
  try {
    const current = await auth.getSession();
    if (current.error?.name === 'AuthRetryableFetchError' || current.error?.status >= 500) return 'unavailable';
    const session = current.data?.session;
    if (session && session.user?.id !== operatorId) return 'changed';
    if (session?.access_token && !current.error && !refresh) return 'ready';

    const renewed = await auth.refreshSession();
    if (renewed.data?.session?.access_token && !renewed.error) {
      return renewed.data.session.user?.id === operatorId ? 'ready' : 'changed';
    }
    const error = renewed.error;
    if (!error || error.name === 'AuthSessionMissingError' ||
      ['session_not_found', 'refresh_token_not_found', 'refresh_token_already_used', 'invalid_grant', 'session_expired'].includes(error.code)) {
      return 'login';
    }
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}
