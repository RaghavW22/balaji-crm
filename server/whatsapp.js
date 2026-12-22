import { createHmac, timingSafeEqual } from 'node:crypto';

export class SetupError extends Error {}

export function phoneNumber(input) {
  const value = String(input ?? '').replace(/[\s().-]/g, '');
  if (/^[6-9]\d{9}$/.test(value)) return '91' + value;
  if (/^\+?[1-9]\d{7,14}$/.test(value)) return value.replace(/^\+/, '');
  return '';
}

export function settings(input, saved = {}) {
  const token = input.token?.trim() || saved.token;
  const { phoneId, wabaId, template, language, senderNumber = '' } = input;
  if (![token, phoneId, wabaId, template, language, senderNumber].every(v => typeof v === 'string') ||
      !token || !/^\S+$/.test(token) || !/^\d+$/.test(phoneId) || !/^\d+$/.test(wabaId))
    throw new SetupError('Enter a token, Phone Number ID and WhatsApp Business Account ID.');
  if (!/^[a-z0-9_]+$/.test(template || '') || !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language || ''))
    throw new SetupError('Enter the approved template name and language code.');
  const contacts = String(input.contacts || '').split(/[,\n]/).map(s => s.trim()).filter(Boolean);
  const optedIn = [...new Set(contacts.map(phoneNumber))];
  if (optedIn.includes('')) throw new SetupError('Check each opted-in phone number. Use the country code.');
  return { token, phoneId, wabaId, template, language, senderNumber, optedIn };
}

export async function graph(config, path, payload) {
  const version = process.env.WHATSAPP_GRAPH_VERSION || 'v25.0';
  const response = await fetch('https://graph.facebook.com/' + version + '/' + path, {
    method: payload ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(15000),
    body: payload ? JSON.stringify(payload) : undefined
  });
  const data = await response.json();
  if (!response.ok || data.error) {
    const code = Number(data.error?.code) || response.status;
    throw new SetupError('Meta rejected the request (code ' + code + '). Check access, permissions and template settings.');
  }
  return data;
}

export async function validate(config, request = graph) {
  const { wabaId, phoneId, template, language } = config;
  const [numbers, templates] = await Promise.all([
    request(config, wabaId + '/phone_numbers?fields=id&limit=100'),
    request(config, wabaId + '/message_templates?name=' + template + '&fields=name,status,language,components&limit=100')
  ]);
  if (!numbers.data?.some(n => n.id === phoneId))
    throw new SetupError('This Phone Number ID was not found on that business account.');
  const match = templates.data?.find(t => t.name === template && t.language === language && t.status === 'APPROVED');
  if (!match) throw new SetupError('No approved template found for this name and language.');
  const parts = match.components || [];
  const body = parts.find(p => p.type === 'BODY')?.text || '';
  if (!parts.some(p => p.type === 'HEADER' && p.format === 'IMAGE') ||
      body.match(/\{\{.*?\}\}/g)?.join() !== '{{1}},{{2}},{{3}}' ||
      parts.some(p => p.type === 'BUTTONS' && p.buttons.some(b => b.url?.includes('{{'))))
    throw new SetupError('Use an image header and exactly three body variables in order for product, price and specifications. Use static buttons only.');
}

export function prepare(config, product, to, key) {
  if (!product) throw new SetupError('No catalog match.');
  const photo = product.imageUrl || (Array.isArray(product.extraImageUrls)
    ? product.extraImageUrls[0] : product.extraImageUrls?.split(/[,\n]/)[0]);
  if (!photo || !URL.canParse(photo) || new URL(photo).protocol !== 'https:')
    throw new SetupError('A public HTTPS product image is required.');
  if (!product.name || !product.price) throw new SetupError('Product name or price missing.');
  const [name, price, specs] = [product.name, [product.price, product.unit].filter(Boolean).join(' '),
    product.specs || 'Available on request'].map(v => String(v).replace(/\s+/g, ' ').trim());
  if (name.length + price.length + specs.length > 900)
    throw new SetupError('Product details are too long for the template.');
  const info = { templateName: config.template, matchedProduct: name, priceSent: price, specsSent: specs, photoSent: photo };
  const payload = {
    messaging_product: 'whatsapp', to, type: 'template', biz_opaque_callback_data: key,
    template: {
      name: config.template, language: { code: config.language },
      components: [
        { type: 'header', parameters: [{ type: 'image', image: { link: photo } }] },
        { type: 'body', parameters: [name, price, specs].map(text => ({ type: 'text', text })) }
      ]
    }
  };
  return { info, payload };
}

export function validSignature(raw, signature, secret) {
  if (!secret || !/^sha256=[a-f0-9]{64}$/.test(signature || '')) return false;
  const digest = createHmac('sha256', secret).update(raw).digest();
  return timingSafeEqual(digest, Buffer.from(signature.slice(7), 'hex'));
}

// Webhooks can arrive before the send response and out of order.
export function transition(record, event) {
  const rank = ['pending', 'unknown', 'accepted', 'sent', 'failed', 'delivered', 'read'];
  if (!record || (record.messageId && record.messageId !== event.id) ||
      rank.indexOf(event.status) <= rank.indexOf(record.status)) return null;
  return {
    status: event.status, messageId: event.id || '',
    reason: event.status === 'failed' ? event.reason || 'Meta delivery failure (' + (event.errors?.[0]?.code || 'unknown') + ').'
      : event.status === 'unknown' ? 'No confirmation from Meta. Automatic retry suppressed.' : ''
  };
}
