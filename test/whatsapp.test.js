import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { dispatch, handleWhatsApp } from '../server/whatsappEngine.js';
import { phoneNumber, settings, validate, prepare, transition, SetupError } from '../server/whatsapp.js';

const input = {
  apiKey: 'test-only',
  appId: 'app-123',
  appName: 'BalajiCRM',
  source: '917834811114',
  template: 'buyer_inquiry_reply',
  language: 'en_US'
};
const saved = { ...settings(input), enabled: true, revision: 'v1' };
const lead = { query_id: 'IMQ_UID_24', buyer: { phone: '9876543210' }, enquiredProductsList: ['DEF'] };
const product = { name: 'DEF', price: '₹100', unit: 'per litre', specs: '20\n litres', imageUrl: 'https://example.org/photo.jpg' };
const match = async () => [{ catalogProduct: product }];
const approved = {
  id: 'tpl-uuid-1',
  elementName: input.template,
  languageCode: input.language,
  status: 'APPROVED',
  templateType: 'IMAGE',
  data: 'Product {{1}} price {{2}} specs {{3}}.'
};
const gupshupMock = async () => ({ templates: [approved] });

function store(initial = saved) {
  const doc = (id, data) => {
    const ref = {
      id, data: () => data, get: async () => ({ data: () => data, exists: !!data }),
      set: v => { data = v; }, update: v => { data = { ...data, ...v }; }, delete: () => { data = undefined; }
    };
    ref.ref = ref;
    return ref;
  };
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
  const records = {
    doc: () => record,
    where: () => ({ limit: () => ({ get: () => ({ docs: record.data() ? [record] : [] }) }) }),
    orderBy: () => ({ limit: () => ({ get: () => ({ docs: [record] }) }) })
  };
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
  const res = {
    setHeader() {},
    writeHead(code) { this.code = code; },
    end(raw) { this.data = raw ? JSON.parse(raw) : null; }
  };
  await handleWhatsApp(req, res, () => state, gupshupMock);
  return res;
}

test('normalizes India and international numbers, rejects invalid numbers', () => {
  assert.equal(phoneNumber('98765-43210'), '919876543210');
  assert.equal(phoneNumber('+1 (202) 555-0100'), '12025550100');
  assert.equal(phoneNumber('N/A'), '');
  assert.throws(() => settings({ ...input, appId: '../' }), SetupError);
  assert.throws(() => settings({ ...input, source: 'N/A' }), SetupError);
  assert.equal(settings({ ...input, apiKey: '' }, saved).apiKey, saved.apiKey);
});

test('requires an approved three-variable IMAGE template in Gupshup', async () => {
  await validate(saved, gupshupMock);
  for (const change of [{ language: 'hi' }, { template: 'other' }])
    await assert.rejects(validate({ ...saved, ...change }, gupshupMock), SetupError);
  for (const change of [{ status: 'PENDING' }, { templateType: 'TEXT' }, { data: 'Only {{1}}' }])
    await assert.rejects(validate(saved, async () => ({ templates: [{ ...approved, ...change }] })), SetupError);
  assert.throws(() => prepare(saved, { ...product, imageUrl: '' }, '123', 'a'), SetupError);
});

test('new buyer numbers work without a list and old settings never expose apiKey', async () => {
  process.env.WHATSAPP_ADMIN_UIDS = 'owner';
  const state = store({ ...saved, optedIn: [] });
  const admin = await api(state, 'settings');
  assert.equal(admin.code, 200);
  assert.equal('contacts' in admin.data || 'optedIn' in admin.data, false);
  assert.equal(admin.data.apiKey, undefined);
  const sent = [];
  await dispatch(state, { ...lead, buyer: { phone: '+91 87654 32109' } }, match, async (_, path, data) => {
    sent.push(data.destination);
    return { status: 'submitted', messageId: 'gs-msg-new' };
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

test('one Gupshup template with image and three fields, replay suppressed, accepted is not delivered', async () => {
  const state = store();
  let calls = 0;
  const request = async (_, path, payload) => {
    calls++;
    assert.equal(path, 'api/v1/template/msg');
    assert.equal(payload.source, '917834811114');
    assert.equal(payload.destination, '919876543210');
    const tpl = JSON.parse(payload.template);
    const msg = JSON.parse(payload.message);
    assert.equal(tpl.id, 'buyer_inquiry_reply');
    assert.deepEqual(tpl.params, ['DEF', '₹100 per litre', '20 litres']);
    assert.equal(msg.type, 'image');
    assert.equal(msg.image.link, product.imageUrl);
    return { status: 'submitted', messageId: 'gs-1' };
  };
  await dispatch(state, lead, match, request);
  await dispatch(state, lead, match, request);
  assert.equal(calls, 1);
  assert.equal(state.record.data().status, 'accepted');
  const result = await api(state, 'status');
  assert.equal(result.data.statuses[lead.query_id].sent, false);
});

test('stopped, no match and mid-match stop never contact Gupshup', async () => {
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

test('authenticated Gupshup webhook events advance status, reject replay regressions and revoke consent on STOP', async () => {
  process.env.WHATSAPP_VERIFY_TOKEN = 'fake-token';
  const state = store();
  await dispatch(state, lead, match, async () => ({ status: 'submitted', messageId: 'gs-1' }));

  const eventPayload = {
    app: 'BalajiCRM',
    type: 'message-event',
    payload: { id: 'wamid.1', gsId: 'gs-1', type: 'delivered', destination: '919876543210' }
  };
  assert.equal((await api(state, 'webhook', eventPayload, {})).code, 403);
  assert.equal(state.record.data().status, 'accepted');

  assert.equal((await api(state, 'webhook?token=fake-token', eventPayload, {})).code, 200);
  assert.equal(state.record.data().status, 'delivered');

  await api(state, 'webhook?token=fake-token', {
    ...eventPayload,
    payload: { id: 'wamid.1', gsId: 'gs-1', type: 'read', destination: '919876543210' }
  }, {});
  assert.equal(state.record.data().status, 'read');

  await api(state, 'webhook?token=fake-token', {
    app: 'BalajiCRM',
    type: 'message',
    payload: { source: '919876543210', type: 'text', payload: { text: 'STOP' } }
  }, {});
  assert.equal((await state.config.collection('optOuts').doc('919876543210').get()).exists, true);

  state.record.delete();
  let attempts = 0;
  await dispatch(state, { ...lead, query_id: 'IMQ_UID_25' }, match, () => attempts++);
  assert.equal(attempts, 0);
  assert.equal(state.record.data().status, 'blocked');
  assert.match(state.record.data().reason, /opted out/);
  assert.equal(transition({ status: 'sent', messageId: 'one' }, { status: 'read', id: 'two' }), null);
  assert.equal(transition({ status: 'accepted' }, { status: 'failed', code: 10 }).status, 'failed');
});

test('admin-only configuration, redacted responses, test without saving, start, stop and clear', async () => {
  process.env.WHATSAPP_ADMIN_UIDS = 'owner';
  process.env.WHATSAPP_VERIFY_TOKEN = 'fake-token';
  const state = store();
  state.config.delete();
  assert.equal((await api(state, 'settings', null, {})).code, 401);
  assert.equal((await api(state, 'start', input, { authorization: 'Bearer other' })).code, 403);
  assert.equal((await api(state, 'test', input)).data.valid, true);
  assert.equal(state.config.data(), undefined);
  const result = await api(state, 'start', input);
  assert.equal(result.data.enabled, true);
  assert.equal(result.data.apiKey, undefined);
  assert.equal((await api(state, 'settings')).data.apiKey, undefined);
  assert.equal((await api(state, 'start', input)).code, 400);
  assert.equal((await api(state, 'stop', {})).data.enabled, false);
  assert.equal((await api(state, 'clear', {})).data.configured, false);
});

test('carousel template sends all product images in one swipeable message and pads single-image products', async () => {
  const carouselCfg = { ...saved, templateType: 'CAROUSEL' };
  const multiProd = {
    ...product,
    extraImageUrls: ['https://example.org/photo2.jpg', 'https://example.org/photo.jpg', 'https://example.org/photo3.jpg']
  };
  const res = prepare(carouselCfg, multiProd, '919876543210', 'IMQ_UID_99');
  const msg = JSON.parse(res.payload.message);
  assert.equal(msg.type, 'carousel');
  assert.equal(msg.cardHeaderType, 'IMAGE');
  assert.deepEqual(msg.cards, [
    { link: 'https://example.org/photo.jpg' },
    { link: 'https://example.org/photo2.jpg' },
    { link: 'https://example.org/photo3.jpg' }
  ]);
  const singleRes = prepare(carouselCfg, product, '919876543210', 'IMQ_UID_100');
  assert.equal(JSON.parse(singleRes.payload.message).cards.length, 2);

  // Dual-template mode: 1 image uses standard IMAGE template, 2+ images uses carouselTemplate
  const dualCfg = { ...saved, templateType: 'IMAGE', carouselTemplate: 'buyer_inquiry_carousel' };
  const dualSingle = prepare(dualCfg, product, '919876543210', 'IMQ_UID_101');
  assert.equal(JSON.parse(dualSingle.payload.template).id, 'buyer_inquiry_reply');
  assert.equal(JSON.parse(dualSingle.payload.message).type, 'image');
  const dualMulti = prepare(dualCfg, multiProd, '919876543210', 'IMQ_UID_102');
  assert.equal(JSON.parse(dualMulti.payload.template).id, 'buyer_inquiry_carousel');
  assert.equal(JSON.parse(dualMulti.payload.message).type, 'carousel');
  assert.equal(JSON.parse(dualMulti.payload.message).cards.length, 3);
});
