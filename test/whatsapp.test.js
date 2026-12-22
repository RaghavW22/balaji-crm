import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createHmac } from 'node:crypto';
import { dispatch, handleWhatsApp } from '../server/whatsappEngine.js';
import { phoneNumber, settings, validate, prepare, transition, SetupError } from '../server/whatsapp.js';

const input = { token: 'test-only', phoneId: '321', wabaId: '123', template: 'buyer_inquiry_reply',
  language: 'en_US' };
const saved = { ...settings(input), enabled: true, revision: 'v1' };
const lead = { query_id: 'IMQ_UID_24', buyer: { phone: '9876543210' }, enquiredProductsList: ['DEF'] };
const product = { name: 'DEF', price: '₹100', unit: 'per litre', specs: '20\n litres', imageUrl: 'https://example.org/photo.jpg' };
const match = async () => [{ catalogProduct: product }];
const approved = { name: input.template, language: input.language, status: 'APPROVED', components: [
  { type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'Product {{1}} price {{2}} specs {{3}}.' }
] };
const meta = async (_, path) => ({ data: path.includes('phone_numbers') ? [{ id: '321' }] : [approved] });

function store(initial = saved) {
  const doc = (id, data) => ({
    id, data: () => data, get: async () => ({ data: () => data, exists: !!data }),
    set: v => { data = v; }, update: v => { data = { ...data, ...v }; }, delete: () => { data = undefined; }
  });
  const config = doc('config', initial);
  const optOuts = new Map();
  config.collection = name => {
    assert.equal(name, 'optOuts');
    return { doc(number) {
      if (!optOuts.has(number)) optOuts.set(number, doc(number));
      return optOuts.get(number);
    } };
  };
  const record = doc(lead.query_id);
  const records = { doc: () => record, orderBy: () => ({ limit: () => ({ get: () => ({ docs: [record] }) }) }) };
  const db = {
    collection: () => ({ get: () => ({ docs: [doc('p', product)] }) }),
    runTransaction: fn => fn({ get: ref => ref.get(), create: (ref, v) => ref.set(v),
      update: (ref, v) => ref.update(v), set: (ref, v) => ref.set(v) })
  };
  const auth = { verifyIdToken: async uid => ({ uid }) };
  return { config, record, records, db, auth };
}

async function api(state, action, data, headers = { authorization: 'Bearer owner' }) {
  const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []);
  Object.assign(req, { url: '/api/whatsapp/' + action, method: data ? 'POST' : 'GET', headers });
  const res = { setHeader() {}, writeHead(code) { this.code = code; }, end(raw) { this.data = JSON.parse(raw); } };
  await handleWhatsApp(req, res, () => state, meta);
  return res;
}

test('normalizes India and international numbers, rejects invalid numbers', () => {
  assert.equal(phoneNumber('98765-43210'), '919876543210');
  assert.equal(phoneNumber('+1 (202) 555-0100'), '12025550100');
  assert.equal(phoneNumber('N/A'), '');
  assert.throws(() => settings({ ...input, phoneId: '../' }), SetupError);
  assert.equal(settings({ ...input, token: '' }, saved).token, saved.token);
});

test('requires a matching sender and an approved three-variable media template', async () => {
  await validate(saved, meta);
  for (const change of [{ phoneId: '456' }, { language: 'hi' }, { template: 'other' }])
    await assert.rejects(validate({ ...saved, ...change }, meta), SetupError);
  for (const change of [{ status: 'PENDING' }, { components: approved.components.slice(1) }])
    await assert.rejects(validate(saved, async (cfg, path) => path.includes('templates')
      ? { data: [{ ...approved, ...change }] } : meta(cfg, path)), SetupError);
  assert.throws(() => prepare(saved, { ...product, imageUrl: '' }, '123', 'a'), SetupError);
});

test('new buyer numbers work without a list and old settings never expose it', async () => {
  process.env.WHATSAPP_ADMIN_UIDS = 'owner';
  const state = store({ ...saved, optedIn: [] });
  const admin = await api(state, 'settings');
  assert.equal(admin.code, 200);
  assert.equal('contacts' in admin.data || 'optedIn' in admin.data, false);
  const sent = [];
  await dispatch(state, { ...lead, buyer: { phone: '+91 87654 32109' } }, match, async (_, path, data) => {
    sent.push(data.to);
    return { messages: [{ id: 'wamid.new' }] };
  });
  assert.deepEqual(sent, ['918765432109']);
});

test('a STOP arriving during matching or an invalid phone prevents delivery', async () => {
  for (const phone of ['N/A', lead.buyer.phone]) {
    const state = store();
    let calls = 0;
    await dispatch(state, { ...lead, buyer: { phone } }, async () => {
      state.config.collection('optOuts').doc('919876543210').set({ stoppedAt: Date.now() });
      return match();
    }, () => calls++);
    assert.equal(calls, 0);
    assert.equal(state.record.data().status, 'blocked');
  }
});

test('one template with image and three fields, replay suppressed, accepted is not delivered', async () => {
  const state = store();
  let calls = 0;
  const request = async (_, path, payload) => {
    calls++;
    assert.equal(path, '321/messages');
    assert.equal(payload.to, '919876543210');
    assert.equal(payload.biz_opaque_callback_data, lead.query_id);
    const [header, body] = payload.template.components;
    assert.equal(header.parameters[0].image.link, product.imageUrl);
    assert.deepEqual(body.parameters.map(p => p.text), ['DEF', '₹100 per litre', '20 litres']);
    return { messages: [{ id: 'wamid.1' }] };
  };
  await dispatch(state, lead, match, request);
  await dispatch(state, lead, match, request);
  assert.equal(calls, 1);
  assert.equal(state.record.data().status, 'accepted');
  const result = await api(state, 'status');
  assert.equal(result.data.statuses[lead.query_id].sent, false);
});

test('stopped, no match and mid-match stop never contact Meta', async () => {
  let calls = 0;
  for (const changes of [{ enabled: false }, {}]) {
    const state = store({ ...saved, ...changes });
    await dispatch(state, lead, async () => [], () => calls++);
    assert.equal(state.record.data()?.status, changes.enabled === false ? undefined : 'blocked');
  }
  const state = store();
  await dispatch(state, lead, () => { state.config.update({ enabled: false }); return match(); }, () => calls++);
  assert.equal(calls, 0);
});

test('timeouts and rejected sends have distinct states and cannot double send', async () => {
  for (const err of [new Error('network'), new SetupError('rejected')]) {
    const state = store();
    let calls = 0;
    for (let n = 0; n < 2; n++) await dispatch(state, lead, match, () => { calls++; throw err; });
    assert.equal(state.record.data().status, err instanceof SetupError ? 'failed' : 'unknown');
    assert.equal(calls, 1);
  }
});

test('signed events advance status, reject replay regressions and revoke consent on STOP', async () => {
  process.env.WHATSAPP_APP_SECRET = 'fake-secret';
  const state = store();
  await dispatch(state, lead, match, async () => ({ messages: [{ id: 'wamid.1' }] }));
  const value = { metadata: { phone_number_id: '321' },
    messages: [{ from: '919876543210', text: { body: 'STOP' } }],
    statuses: ['delivered', 'read', 'sent'].map(status => ({ id: 'wamid.1', status, biz_opaque_callback_data: lead.query_id })) };
  const payload = { entry: [{ id: '123', changes: [{ value }] }] };
  assert.equal((await api(state, 'webhook', payload, {})).code, 403);
  assert.equal(state.record.data().status, 'accepted');
  const signature = 'sha256=' + createHmac('sha256', 'fake-secret').update(JSON.stringify(payload)).digest('hex');
  assert.equal((await api(state, 'webhook', payload, { 'x-hub-signature-256': signature })).code, 200);
  assert.equal(state.record.data().status, 'read');
  assert.equal((await state.config.collection('optOuts').doc('919876543210').get()).exists, true);
  state.record.delete();
  let attempts = 0;
  await dispatch(state, { ...lead, query_id: 'IMQ_UID_25' }, match, () => attempts++);
  assert.equal(attempts, 0);
  assert.equal(state.record.data().status, 'blocked');
  assert.match(state.record.data().reason, /opted out/);
  assert.equal(transition({ status: 'sent', messageId: 'one' }, { status: 'read', id: 'two' }), null);
  assert.equal(transition({ status: 'accepted' }, { status: 'failed', errors: [{ code: 10 }] }).status, 'failed');
});

test('admin-only configuration, redacted responses, test without saving, start, stop and clear', async () => {
  process.env.WHATSAPP_ADMIN_UIDS = 'owner';
  process.env.WHATSAPP_APP_SECRET = 'fake-secret';
  process.env.WHATSAPP_VERIFY_TOKEN = 'fake-token';
  const state = store();
  state.config.delete();
  assert.equal((await api(state, 'settings', null, {})).code, 401);
  assert.equal((await api(state, 'start', input, { authorization: 'Bearer other' })).code, 403);
  assert.equal((await api(state, 'test', input)).data.valid, true);
  assert.equal(state.config.data(), undefined);
  const result = await api(state, 'start', input);
  assert.equal(result.data.enabled, true);
  assert.equal(result.data.token, undefined);
  assert.equal((await api(state, 'settings')).data.token, undefined);
  assert.equal((await api(state, 'start', input)).code, 400);
  assert.equal((await api(state, 'stop', {})).data.enabled, false);
  assert.equal((await api(state, 'clear', {})).data.configured, false);
});
