import test from 'node:test';
import assert from 'node:assert/strict';
import { geminiJson } from '../server/gemini.js';

function run(steps, apiKey = 'mock-key') {
  const calls = [];
  const delays = [];
  const result = geminiJson({
    apiKey, model: 'gemini-3.5-flash-lite', task: 'test', prompt: 'synthetic input',
    validate: data => Array.isArray(data.matches),
    wait: async ms => delays.push(ms),
    request: async (url, options) => {
      calls.push({ url, options });
      const step = steps.shift();
      if (step instanceof Error) throw step;
      if (typeof step === 'number') return new Response('{}', { status: step });
      if (step instanceof Response) return step;
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(step) }] } }] });
    }
  });
  return { calls, delays, result };
}

test('overload then timeout recovers with backoff and model rotation', async () => {
  const { calls, delays, result } = run([503, new DOMException('timeout', 'TimeoutError'), { matches: [] }]);
  assert.deepEqual((await result).result, { matches: [] });
  assert.equal(calls.length, 3);
  assert.match(calls[0].url, /flash-lite:generateContent$/);
  assert.match(calls[1].url, /flash:generateContent$/);
  assert.equal(calls[2].url, calls[0].url);
  assert.ok(delays[0] >= 1000 && delays[1] >= 2000);
  assert.ok(calls.every(c => !c.url.includes('mock-key') && c.options.headers['x-goog-api-key'] === 'mock-key'));
});

test('respects Retry-After and does not keep trying after valid no-match', async () => {
  const { calls, delays, result } = run([
    new Response('{}', { status: 429, headers: { 'Retry-After': '8' } }), { matches: [{ matchedIndex: null }] }
  ]);
  assert.deepEqual((await result).result.matches, [{ matchedIndex: null }]);
  assert.equal(calls.length, 2);
  assert.deepEqual(delays, [8000]);
});

test('permanent errors stop immediately, malformed keys never leave the process', async () => {
  for (const status of [400, 401, 403]) {
    const { calls, result } = run([status]);
    assert.equal(await result, null);
    assert.equal(calls.length, 1);
  }
  for (const key of ['', 'fake extra text']) {
    const { calls, result } = run([], key);
    assert.equal(await result, null);
    assert.equal(calls.length, 0);
  }
});

test('persistent timeouts, malformed output and overload stop after three attempts', async () => {
  for (const failure of [new DOMException('timeout', 'TimeoutError'), {}, 503, new TypeError('connection')]) {
    const { calls, delays, result } = run(Array(3).fill(failure));
    assert.equal(await result, null);
    assert.equal(calls.length, 3);
    assert.equal(delays.length, 2);
  }
});
