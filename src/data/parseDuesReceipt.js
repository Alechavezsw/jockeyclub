import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { signedDuesReceiptUrl } from './storage';

/** Lee imagen/PDF como base64 (sin prefijo data:). */
export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || '');
      const comma = raw.indexOf(',');
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Gemini desglosa el comprobante. Si falla o no hay key, devolve null (no bloquea el cobro).
 */
export async function parseDuesReceipt(file, { expectedAmount = null, methodHint = null } = {}) {
  if (!file || !isSupabaseConfigured || !supabase) return null;
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData?.session?.access_token) return null;

  let base64;
  try {
    base64 = await fileToBase64(file);
  } catch {
    return null;
  }
  if (!base64) return null;

  try {
    const { data, error } = await supabase.functions.invoke('parse-dues-receipt', {
      body: {
        mimeType: file.type || 'application/octet-stream',
        fileName: file.name || 'comprobante',
        base64,
        expectedAmount: expectedAmount != null ? Number(expectedAmount) : null,
        methodHint: methodHint || null,
      },
    });
    if (error || data?.error) return null;
    if (!data || typeof data !== 'object') return null;
    return {
      amount: data.amount != null && Number.isFinite(Number(data.amount)) ? Number(data.amount) : null,
      date: data.date ? String(data.date).slice(0, 10) : null,
      time: data.time ? String(data.time) : null,
      method: data.method ? String(data.method) : null,
      bankOrCard: data.bankOrCard ? String(data.bankOrCard) : null,
      reference: data.reference ? String(data.reference) : null,
      payerName: data.payerName ? String(data.payerName) : null,
      coveredMonths: Array.isArray(data.coveredMonths)
        ? data.coveredMonths.map((value) => String(value || '').slice(0, 7)).filter((value) => /^\d{4}-\d{2}$/.test(value))
        : [],
      notes: data.notes ? String(data.notes) : null,
      confidence: data.confidence != null ? Number(data.confidence) : null,
      source: data.source || 'gemini',
    };
  } catch {
    return null;
  }
}

/** Arma un archivo desde el comprobante que el socio ya subió. */
export async function fileFromStoredReceipt(receipt) {
  if (!receipt) return null;
  const name = receipt.name || 'comprobante';
  if (receipt.dataUrl) {
    const response = await fetch(receipt.dataUrl);
    if (!response.ok) return null;
    const blob = await response.blob();
    return new File([blob], name, { type: receipt.mimeType || blob.type || 'application/octet-stream' });
  }
  if (!receipt.path) return null;
  const url = await signedDuesReceiptUrl(receipt.path);
  if (!url) return null;
  const response = await fetch(url);
  if (!response.ok) return null;
  const blob = await response.blob();
  return new File([blob], name, { type: receipt.mimeType || blob.type || 'application/octet-stream' });
}
