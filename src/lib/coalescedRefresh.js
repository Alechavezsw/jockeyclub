/**
 * Agrupa pedidos de relectura: varios avisos seguidos (foco + pestaña visible,
 * o un envío masivo que dispara cientos de avisos en vivo) hacen una sola lectura.
 * Si llega un pedido mientras lee, vuelve a leer una vez al terminar.
 */
export function createCoalescedRefresh(run, { waitMs = 1500, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer = null;
  let running = false;
  let again = false;
  let stopped = false;

  const execute = async () => {
    timer = null;
    if (stopped) return;
    running = true;
    try {
      await run();
    } catch {
      /* el que llama decide qué hacer con el error; acá sólo se agrupa */
    } finally {
      running = false;
      if (again && !stopped) {
        again = false;
        request();
      }
    }
  };

  function request() {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    if (timer) return;
    timer = setTimer(() => { void execute(); }, waitMs);
  }

  request.stop = () => {
    stopped = true;
    if (timer) clearTimer(timer);
    timer = null;
  };

  return request;
}
