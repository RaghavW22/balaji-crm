import { randomUUID } from 'node:crypto';
import { gupshup, prepare, settings, SetupError, transition, validate, validWebhookToken, phoneNumber } from './whatsapp.js';

const workspace = 'balaji_company_workspace';
const admins = () => (process.env.WHATSAPP_ADMIN_UIDS || '').split(',').map(s => s.trim()).filter(Boolean);
let connection;

async function connect() {
  const { initializeApp, cert, applicationDefault } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { getAuth } = await import('firebase-admin/auth');
  const credential = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
    ? cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)) : applicationDefault();
  const app = initializeApp({ credential }, 'whatsapp');
  const db = getFirestore(app);
  // Outside /users, which is client-readable under the shared workspace rules.
  const config = db.doc('privateWhatsApp/' + workspace);
  return { db, auth: getAuth(app), config, records: config.collection('dispatches') };
}

function backend() {
  if (!admins().length) throw new SetupError('WhatsApp is not configured on the server. Set up Firebase Admin and WHATSAPP_ADMIN_UIDS.');
  return connection ??= connect();
}

async function update(db, ref, event, source) {
  await db.runTransaction(async tx => {
    const record = (await tx.get(ref)).data();
    if (!record || record.status === 'blocked' || record.source !== source) return;
    const patch = transition(record, event);
    if (patch) tx.update(ref, patch);
  });
}

export async function dispatch({ db, config, records }, lead, match, request = gupshup) {
  const key = lead.query_id;
  if (!/^IMQ_UID_\d+$/.test(key)) return;
  const ref = records.doc(key);
  const saved = (await config.get()).data();
  if (!saved?.enabled || (await ref.get()).exists) return;
  const to = phoneNumber(lead.buyer?.phone);
  let prepared, reason;
  try {
    if (!to) throw new SetupError('Invalid buyer phone number.');
    const products = await db.collection('users/' + workspace + '/products').get();
    const catalog = products.docs.map(doc => ({ ...doc.data(), id: doc.id }));
    const matches = await match(lead.enquiredProductsList || [], lead.product?.name, catalog);
    prepared = prepare(saved, matches[0]?.catalogProduct, to, key);
  } catch (err) {
    reason = err instanceof SetupError ? err.message : 'Unable to prepare WhatsApp message.';
  }

  // Reserve before contacting Gupshup. Never retry an ambiguous network result.
  const claimed = await db.runTransaction(async tx => {
    const current = (await tx.get(config)).data();
    if (!current?.enabled || current.revision !== saved.revision || (await tx.get(ref)).exists) return false;
    // Check STOP at reservation time, including requests received while Gemini was matching.
    const blocked = to && (await tx.get(config.collection('optOuts').doc(to))).exists;
    const skipReason = blocked ? 'Buyer opted out of WhatsApp.' : reason;
    tx.create(ref, {
      createdAt: Date.now(),
      source: saved.source,
      status: skipReason ? 'blocked' : 'pending',
      reason: skipReason || '',
      ...prepared?.info
    });
    return !skipReason;
  });
  if (!claimed) return;
  let event;
  try {
    const result = await request(saved, 'api/v1/template/msg', prepared.payload);
    const id = result.messageId || result.messages?.[0]?.id;
    event = id ? { status: 'accepted', id } : { status: 'unknown' };
  } catch (err) {
    event = err instanceof SetupError ? { status: 'failed', reason: err.message } : { status: 'unknown' };
  }
  await update(db, ref, event, saved.source);
}

export async function sendWhatsApp(lead, sender, match) {
  if (!admins().length || !process.env.WHATSAPP_VERIFY_TOKEN) return;
  if (!/^[^@\s]+@indiamart\.com$/i.test(sender || '')) return;
  await dispatch(await backend(), lead, match);
}

async function webhook({ db, config, records }, payload) {
  const saved = (await config.get()).data();
  if (!saved?.source) return;
  if (payload.type === 'message') {
    const msg = payload.payload || {};
    const text = msg.payload?.text || msg.text || msg.payload?.title || '';
    if (!/^(stop|unsubscribe|opt out|cancel|end|quit)$/i.test(String(text).trim())) return;
    const number = phoneNumber(msg.source || msg.sender?.phone);
    if (number) await config.collection('optOuts').doc(number).set({ stoppedAt: Date.now() });
    return;
  }
  if (payload.type === 'message-event') {
    const ev = payload.payload || {};
    const status = ev.type;
    if (!['sent', 'delivered', 'read', 'failed'].includes(status)) return;
    const messageId = ev.gsId || ev.id;
    if (!messageId) return;
    const snap = await records.where('messageId', '==', messageId).limit(1).get();
    const ref = snap.docs[0]?.ref;
    if (ref) {
      await update(db, ref, {
        id: messageId,
        status,
        reason: ev.payload?.reason || ev.reason || '',
        code: ev.payload?.code || ev.code
      }, saved.source);
    }
  }
}

async function body(req, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new SetupError('Request too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function publicSettings(data = {}) {
  const { appId, appName, source, template, carouselTemplate, language, revision } = data;
  return {
    appId, appName, source, template, carouselTemplate, language, revision,
    configured: !!data.apiKey, enabled: !!data.enabled
  };
}

export async function handleWhatsApp(req, res, getBackend = backend, request = gupshup) {
  res.setHeader('Cache-Control', 'no-store');
  const reply = (code, data) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  try {
    const { pathname, searchParams: params } = new URL(req.url, 'http://localhost');
    const action = pathname.slice('/api/whatsapp/'.length);
    if (action === 'webhook') {
      const verify = process.env.WHATSAPP_VERIFY_TOKEN;
      if (req.method === 'GET') {
        if (!verify || !validWebhookToken(params.get('token'), verify)) return reply(403, {});
        res.writeHead(200);
        return res.end();
      }
      if (req.method !== 'POST') return reply(403, {});
      const token = params.get('token') || req.headers['x-webhook-secret'];
      if (!verify || !validWebhookToken(token, verify)) return reply(403, {});
      const raw = await body(req, 1024 * 1024);
      await webhook(await getBackend(), JSON.parse(raw));
      res.writeHead(200);
      return res.end();
    }

    const bearer = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    if (!bearer) return reply(401, { error: 'Sign in first.' });
    const store = await getBackend();
    const { auth, config, records, db } = store;
    const user = await auth.verifyIdToken(bearer, true).catch(() => null);
    if (!user || user.firebase?.sign_in_provider === 'anonymous') return reply(401, { error: 'Sign in again.' });
    if (action === 'status' && req.method === 'GET') {
      const saved = (await config.get()).data();
      const recent = await records.orderBy('createdAt', 'desc').limit(100).get();
      const statuses = {};
      for (const doc of recent.docs) {
        const { source, messageId, ...item } = doc.data();
        statuses[doc.id] = { ...item, sent: ['sent', 'delivered', 'read'].includes(item.status) };
      }
      return reply(200, { configured: !!saved?.apiKey, enabled: !!saved?.enabled, statuses });
    }
    if (!admins().includes(user.uid)) return reply(403, { error: 'Only a WhatsApp admin can manage this connection.' });
    const old = (await config.get()).data() || {};
    if (action === 'settings' && req.method === 'GET') return reply(200, publicSettings(old));
    if (req.method !== 'POST') return reply(405, {});
    const input = JSON.parse(await body(req, 65536));
    if (action === 'clear') {
      await config.delete();
      return reply(200, publicSettings());
    }
    if (action === 'stop') {
      if (old.apiKey) await config.update({ enabled: false, revision: randomUUID() });
      return reply(200, publicSettings((await config.get()).data()));
    }
    if (!['test', 'save', 'start'].includes(action)) return reply(404, {});
    const next = settings(input, old);
    const validated = await validate(next, request);
    if (action === 'test') return reply(200, { valid: true, templateType: validated?.templateType || 'IMAGE' });
    if (action === 'start' && !process.env.WHATSAPP_VERIFY_TOKEN)
      throw new SetupError('Configure the Gupshup webhook verification token (WHATSAPP_VERIFY_TOKEN) on the server first.');
    const saved = { ...next, templateType: validated?.templateType || 'IMAGE', revision: randomUUID(), enabled: action === 'start' };
    await db.runTransaction(async tx => {
      if ((await tx.get(config)).data()?.revision !== input.revision)
        throw new SetupError('Settings changed. Reopen settings to refresh.');
      tx.set(config, saved);
    });
    return reply(200, publicSettings(saved));
  } catch (err) {
    if (err instanceof SetupError) return reply(400, { error: err.message });
    return reply(503, { error: 'WhatsApp unavailable. Check Firebase Admin, network and Gupshup configuration.' });
  }
}
