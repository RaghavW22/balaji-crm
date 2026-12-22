import { setTimeout as sleep } from 'node:timers/promises';

function retryDelay(response, data) {
  const header = response.headers?.get('retry-after');
  if (header) {
    const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
    if (ms > 0) return ms;
  }
  const delay = data?.error?.details?.find(item => item.retryDelay)?.retryDelay;
  return /^\d+(\.\d+)?s$/.test(delay) ? parseFloat(delay) * 1000 : 0;
}

// Retry only inference, never email or WhatsApp delivery. Keep secrets and buyer data out of logs.
export async function geminiJson({ apiKey, model, prompt, task, validate, onAttempt, request = fetch, wait = sleep }) {
  if (!apiKey || /\s/.test(apiKey)) {
    console.warn('Gemini credential missing or malformed. Check GEMINI_API_KEY.');
    return null;
  }
  const alternate = 'gemini-3.5-flash';
  const models = [model, model === alternate ? 'gemini-3.5-flash-lite' : alternate, model];
  const body = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0 }
  });

  for (const [attempt, current] of models.entries()) {
    onAttempt?.();
    const label = 'Gemini ' + task + ' (' + current + ') attempt ' + (attempt + 1);
    let delay = 0;
    try {
      const response = await request(
        'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(current) + ':generateContent',
        {
          method: 'POST', signal: AbortSignal.timeout(30000),
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body
        }
      );
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        console.warn(label, 'HTTP', response.status);
        if (![408, 429, 500, 502, 503, 504].includes(response.status) &&
            !(response.status === 404 && attempt === 0)) return null;
        delay = retryDelay(response, data);
        if (delay > 30000) return null;
      } else {
        const data = await response.json();
        const candidate = data.candidates?.[0];
        if (data.promptFeedback?.blockReason || (candidate?.finishReason && candidate.finishReason !== 'STOP')) {
          console.warn(label, 'no complete result');
          return null;
        }
        const text = candidate?.content?.parts?.filter(p => !p.thought).map(p => p.text).join('');
        const result = JSON.parse(text || 'null');
        if (result && validate(result)) {
          console.log(label, 'succeeded');
          return { result, model: current };
        }
        console.warn(label, 'incomplete JSON response');
      }
    } catch (error) {
      console.warn(label, error.name === 'TimeoutError' ? 'timed out' :
        error instanceof SyntaxError ? 'invalid JSON' : 'network error');
    }
    if (attempt + 1 < models.length) {
      await wait(Math.max(delay, 1000 * 2 ** attempt + Math.floor(Math.random() * 500)));
    }
  }
  return null;
}
