// Never forward credentials to a URL supplied by local storage or a shared settings document.
const base = (import.meta.env.VITE_BACKEND_API_URL || 'https://balaji-email-engine.onrender.com').replace(/\/+$/, '');

export async function whatsappApi(user, action, data) {
  const url = new URL(base + '/api/whatsapp/' + action);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))
    throw new Error('WhatsApp requires a secure backend URL.');
  const token = await user.getIdToken();
  const response = await fetch(url, {
    method: data ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(30000), redirect: 'error'
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || 'WhatsApp backend unavailable.');
  return result;
}
