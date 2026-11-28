export const JEV_FLOAT_EVENT = 'jockey-jev-open';

export function openJevFloat(ask = '') {
  const text = String(ask || '').trim();
  window.dispatchEvent(new CustomEvent(JEV_FLOAT_EVENT, {
    detail: { ask: text ? `${text}\n${Date.now()}` : '' },
  }));
}
