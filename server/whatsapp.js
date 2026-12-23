import { createHmac, timingSafeEqual } from 'node:crypto';

export class SetupError extends Error {}

export function phoneNumber(input) {
  const value = String(input ?? '').replace(/[\s().-]/g, '');
  if (/^[6-9]\d{9}$/.test(value)) return '91' + value;
  if (/^\+?[1-9]\d{7,14}$/.test(value)) return value.replace(/^\+/, '');
  return '';
}

export function settings(input, saved = {}) {
  const apiKey = (input.apiKey ?? input.token)?.trim() || saved.apiKey;
  const { appId = '', appName = '', template = '', carouselTemplate = '', language = 'en_US' } = input;
  const source = phoneNumber(input.source);
  if (![apiKey, appId, appName, template, carouselTemplate, language].every(v => typeof v === 'string') ||
      !apiKey || !/^\S+$/.test(apiKey) || !/^[a-zA-Z0-9_-]+$/.test(appId.trim()) || !source)
    throw new SetupError('Enter a Gupshup API Key, App ID and valid Source WhatsApp number.');
  if (!/^[a-zA-Z0-9_-]+$/.test(template.trim()) || !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(language.trim()))
    throw new SetupError('Enter the approved Gupshup Template ID/name and language code.');
  if (carouselTemplate.trim() && !/^[a-zA-Z0-9_-]+$/.test(carouselTemplate.trim()))
    throw new SetupError('Carousel Template ID/name contains invalid characters.');
  return {
    apiKey,
    appId: appId.trim(),
    appName: appName.trim(),
    source,
    template: template.trim(),
    carouselTemplate: carouselTemplate.trim(),
    language: language.trim()
  };
}

export async function gupshup(config, path, payload) {
  const isPost = !!payload;
  const url = isPost
    ? 'https://api.gupshup.io/wa/' + path
    : 'https://api.gupshup.io/wa/' + path;
  const headers = { apikey: config.apiKey };
  let body;
  if (isPost) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(payload).toString();
  } else {
    headers.accept = 'application/json';
  }
  const response = await fetch(url, {
    method: isPost ? 'POST' : 'GET',
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status === 'error') {
    const detail = data.message || response.status;
    throw new SetupError('Gupshup rejected the request (' + detail + '). Check API key, App ID, source number and template settings.');
  }
  return data;
}

export async function validate(config, request = gupshup) {
  const { appId, template, carouselTemplate, language } = config;
  const res = await request(config, 'app/' + encodeURIComponent(appId) + '/template?templateStatus=APPROVED');
  const list = res.templates || res.data || [];
  const findApproved = idOrName => list.find(t =>
    (t.id === idOrName || t.elementName === idOrName) &&
    (!t.languageCode || t.languageCode === language) &&
    (!t.status || t.status === 'APPROVED')
  );
  const match = findApproved(template);
  if (!match) throw new SetupError('No approved Gupshup template found for this ID/name and language.');
  const tplType = (match.templateType || 'IMAGE').toUpperCase();
  if (!['IMAGE', 'CAROUSEL'].includes(tplType))
    throw new SetupError('Gupshup template must be an IMAGE or CAROUSEL template.');
  if (typeof match.data === 'string' && match.data.match(/\{\{.*?\}\}/g)?.join() !== '{{1}},{{2}},{{3}}')
    throw new SetupError('Use an IMAGE or CAROUSEL template with three body variables in order for product, price and specifications.');

  if (carouselTemplate) {
    const cMatch = findApproved(carouselTemplate);
    if (!cMatch) throw new SetupError('No approved Gupshup Carousel template found for "' + carouselTemplate + '" and language.');
    if ((cMatch.templateType || '').toUpperCase() !== 'CAROUSEL')
      throw new SetupError('The Carousel template "' + carouselTemplate + '" must have CAROUSEL type in Gupshup.');
    if (typeof cMatch.data === 'string' && cMatch.data.match(/\{\{.*?\}\}/g)?.join() !== '{{1}},{{2}},{{3}}')
      throw new SetupError('Carousel template must use three body variables in order for product, price and specifications.');
  }
  return { templateType: tplType };
}

function collectHttpsPhotos(product) {
  const extra = Array.isArray(product.extraImageUrls)
    ? product.extraImageUrls
    : (typeof product.extraImageUrls === 'string' ? product.extraImageUrls.split(/[,\n]+/) : []);
  const raw = [product.imageUrl, ...extra].map(u => String(u || '').trim()).filter(Boolean);
  const valid = [...new Set(raw)].filter(u => URL.canParse(u) && new URL(u).protocol === 'https:');
  return valid.slice(0, 10);
}

export function prepare(config, product, to, key) {
  if (!product) throw new SetupError('No catalog match.');
  const photos = collectHttpsPhotos(product);
  if (photos.length === 0)
    throw new SetupError('A public HTTPS product image is required.');
  if (!product.name || !product.price) throw new SetupError('Product name or price missing.');
  const fullSpecs = [
    product.specs || 'Available on request',
    product.description || '',
    product.pdfUrl ? 'Brochure: ' + product.pdfUrl : ''
  ].filter(Boolean).join(' | ');
  const [name, price, specs] = [product.name, [product.price, product.unit].filter(Boolean).join(' '),
    fullSpecs].map(v => String(v).replace(/\s+/g, ' ').trim());
  if (name.length + price.length + specs.length > 900)
    throw new SetupError('Product details are too long for the template.');
  const useDedicatedCarousel = photos.length >= 2 && !!config.carouselTemplate;
  const isCarousel = useDedicatedCarousel || (config.templateType || '').toUpperCase() === 'CAROUSEL';
  const chosenTemplate = useDedicatedCarousel ? config.carouselTemplate : config.template;
  const cards = isCarousel ? (photos.length >= 2 ? photos : [photos[0], photos[0]]) : [photos[0]];
  const info = {
    templateName: chosenTemplate,
    matchedProduct: name,
    priceSent: price,
    specsSent: specs,
    photoSent: photos[0],
    photosCount: cards.length
  };
  const payload = {
    channel: 'whatsapp',
    source: config.source,
    destination: to,
    'src.name': config.appName || config.appId,
    template: JSON.stringify({ id: chosenTemplate, params: [name, price, specs] }),
    message: JSON.stringify(
      isCarousel
        ? { type: 'carousel', cardHeaderType: 'IMAGE', cards: cards.map(link => ({ link })) }
        : { type: 'image', image: { link: photos[0] } }
    )
  };
  return { info, payload, key };
}

export function validWebhookToken(provided, expected) {
  if (!expected || !provided || typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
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
    status: event.status,
    messageId: event.id || '',
    reason: event.status === 'failed'
      ? event.reason || 'Gupshup delivery failure (' + (event.code || 'unknown') + ').'
      : event.status === 'unknown' ? 'No confirmation from Gupshup. Automatic retry suppressed.' : ''
  };
}
