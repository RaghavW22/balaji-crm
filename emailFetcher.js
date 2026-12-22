import 'dotenv/config';
import dns from 'dns';
if (dns.setDefaultResultOrder) {
  dns.setDefaultResultOrder('ipv4first');
}
import imaps from 'imap-simple';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import https from 'https';
import http from 'http';
import {
  parseIndiaMartEmail,
  DEFAULT_TARGET_SENDER,
  cleanProductName,
  stripForComparison,
  normalizeTokens
} from './src/utils/indiamartParser.js';

// Global process error barriers to prevent crashes from async socket/network errors on cloud hosts
process.on('uncaughtException', (err) => {
  console.error(`[${new Date().toLocaleTimeString('en-US', { hour12: false })}] ⚠️ Process Uncaught Exception intercepted:`, err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error(`[${new Date().toLocaleTimeString('en-US', { hour12: false })}] ⚠️ Process Unhandled Rejection intercepted:`, reason?.message || reason);
});

// Resilient promise timeout helper to guarantee operations never hang forever
function withTimeout(promise, ms, timeoutMsg = 'Operation timed out') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(timeoutMsg));
    }, ms);
    promise
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

// ----------------------------------------------------------------------
// ⚙️ CONFIGURATION
// ----------------------------------------------------------------------
const SELLER_EMAIL = (process.env.SELLER_EMAIL || process.env.VITE_SELLER_EMAIL || '').trim();
const SELLER_APP_PASSWORD = (process.env.SELLER_APP_PASSWORD || process.env.SELLER_EMAIL_PASSWORD || process.env.VITE_SELLER_PASSWORD || '').trim();

// Allowed Senders List (Includes IndiaMART addresses and configured target senders)
const DEFAULT_ALLOWED_SENDERS = [
  'buyershelpdesk@indiamart.com',
  'buyershelp+enq@indiamart.com',
  '25128067@pvgcoet.ac.in'
];

let ALLOWED_SENDERS = [...DEFAULT_ALLOWED_SENDERS];
if (process.env.TARGET_SENDER_EMAIL) {
  const envSenders = process.env.TARGET_SENDER_EMAIL.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  for (const s of envSenders) {
    if (!ALLOWED_SENDERS.includes(s)) ALLOWED_SENDERS.push(s);
  }
}
const TARGET_SENDER = ALLOWED_SENDERS.join(', ');
const IMAP_HOST = process.env.IMAP_HOST || 'imap.gmail.com';
const IMAP_PORT = parseInt(process.env.IMAP_PORT || '993', 10);
const POLL_INTERVAL_SECONDS = parseInt(process.env.POLL_INTERVAL_SECONDS || '15', 10);

// Auto Email Reply Settings (can be toggled live from the dashboard Start/Stop Auto-Reply button)
const AUTO_REPLY_STATE_FILE = './auto_reply_state.json';
let AUTO_REPLY_ENABLED = (process.env.AUTO_REPLY_EMAIL_ENABLED || 'true').trim().toLowerCase() === 'true';
const SMTP_HOST = (process.env.SMTP_HOST || 'smtp.gmail.com').trim();
const SMTP_PORT = parseInt(process.env.SMTP_PORT || '465', 10);
const SMTP_FROM_NAME = (process.env.SMTP_FROM_NAME || 'Balaji Enterprises').trim();
const GOOGLE_SCRIPT_WEBHOOK_URL = (process.env.GOOGLE_SCRIPT_WEBHOOK_URL || 'https://script.google.com/macros/s/AKfycbzy0XG4GVI6jgPv_IO7DAUI5oTEEQ9RhL38vT8JmNLSa6Gxtk6NESSkYOJDpqQmxzhE/exec').trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_PRIMARY_MODEL = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();

// Note: Firebase is NOT initialized in the backend fetcher.
// The Node.js process cannot authenticate as a Firestore user, which would cause
// continuous PERMISSION_DENIED gRPC stream errors. Lead/reply data is shared
// with the frontend via local JSON cache files + the HTTP API on port 5001.

// Terminal ANSI Color Formatting
const c = {
  reset: '\x1b[0m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  magenta: '\x1b[35m',
  red: '\x1b[31m',
  gray: '\x1b[90m',
  white: '\x1b[37m',
  bold: '\x1b[1m',
  inverse: '\x1b[7m'
};

const getTs = () => new Date().toLocaleTimeString('en-US', { hour12: false });

console.log(`${c.cyan}${c.bold}`);
console.log(`================================================================================`);
console.log(` 📧 BALAJI CRM - LIVE TERMINAL EMAIL READER & INGESTION ENGINE`);
console.log(`================================================================================${c.reset}`);
console.log(`🎯 ${c.bold}Target Sender Filters${c.reset}: ${c.green}${c.bold}${ALLOWED_SENDERS.join(', ')}${c.reset}`);
console.log(`📡 ${c.bold}IMAP Server Host    ${c.reset} : ${IMAP_HOST}:${IMAP_PORT}`);
console.log(`⏱️  ${c.bold}Polling Frequency   ${c.reset} : Every ${POLL_INTERVAL_SECONDS} seconds`);
console.log(`👤 ${c.bold}Mailbox Account     ${c.reset} : ${SELLER_EMAIL ? `${c.green}${SELLER_EMAIL}${c.reset}` : `${c.yellow}[Not yet configured in .env]${c.reset}`}`);
console.log(`🔒 ${c.bold}Processing Mode     ${c.reset} : ${c.green}Read Each Email Strictly Once (No Demos)${c.reset}`);
console.log(`${c.cyan}================================================================================${c.reset}\n`);

if (!SELLER_EMAIL || !SELLER_APP_PASSWORD) {
  console.log(`${c.yellow}${c.bold}⚠️  ACTION NEEDED TO READ LIVE GMAIL INBOX IN THIS TERMINAL:${c.reset}`);
  console.log(`Configure SELLER_EMAIL and SELLER_APP_PASSWORD in .env.`);
}



import fs from 'fs';

const LEADS_FILE = './leads_cache.json';
const PROCESSED_UIDS_FILE = './processed_uids.json';
const DELETED_LEADS_FILE = './deleted_leads_cache.json'; // Tracks deleted lead identifiers to prevent resurrection
const PRODUCTS_FILE = './products_cache.json';    // Written by frontend via POST /api/sync-products
const SENT_REPLIES_FILE = './sent_replies_cache.json'; // Stores all auto-reply emails sent by the backend
const RECENT_EMAILS_FILE = './recent_emails_cache.json'; // Rolling window of last 10 inbox emails from any sender

try {
  if (fs.existsSync(AUTO_REPLY_STATE_FILE)) {
    const savedState = JSON.parse(fs.readFileSync(AUTO_REPLY_STATE_FILE, 'utf8') || '{}');
    if (typeof savedState.enabled === 'boolean') {
      AUTO_REPLY_ENABLED = savedState.enabled;
    }
  }
} catch (_) { }

// Load or initialize processed UIDs
let processedUids = new Set();
try {
  if (fs.existsSync(PROCESSED_UIDS_FILE)) {
    const raw = fs.readFileSync(PROCESSED_UIDS_FILE, 'utf8');
    processedUids = new Set(JSON.parse(raw || '[]'));
  }
} catch (e) {
  processedUids = new Set();
}

// Load or initialize deleted lead identifiers
let deletedLeads = new Set();
try {
  if (fs.existsSync(DELETED_LEADS_FILE)) {
    const raw = fs.readFileSync(DELETED_LEADS_FILE, 'utf8');
    deletedLeads = new Set(JSON.parse(raw || '[]'));
  }
} catch (e) {
  deletedLeads = new Set();
}

function recordDeletedLead(identifier) {
  if (!identifier) return;
  deletedLeads.add(String(identifier));
  try {
    fs.writeFileSync(DELETED_LEADS_FILE, JSON.stringify([...deletedLeads], null, 2));
  } catch (_) { }
}

function isLeadDeleted(lead) {
  if (!lead) return false;
  if (lead.query_id && deletedLeads.has(String(lead.query_id))) return true;
  if (lead.id && deletedLeads.has(String(lead.id))) return true;
  if (lead.emailUid && deletedLeads.has(String(lead.emailUid))) return true;
  return false;
}

// Helper to save leads locally so the website can immediately access them
function saveLeadToCache(leadData) {
  try {
    if (isLeadDeleted(leadData)) {
      console.log(`ℹ️ Lead (${leadData.query_id || leadData.emailUid || 'N/A'}) was previously deleted by user. Skipping cache.`);
      return;
    }
    let existing = [];
    if (fs.existsSync(LEADS_FILE)) {
      const raw = fs.readFileSync(LEADS_FILE, 'utf8');
      existing = JSON.parse(raw || '[]');
    }
    // Prune any deleted leads that might still be in the file
    existing = existing.filter(item => !isLeadDeleted(item));

    // Prevent duplicate entries:
    // 1) Same emailUid
    // 2) Same query_id
    // 3) Same buyer phone (when not N/A) AND same product name
    // 4) Same subject AND same buyer email AND same product name
    const isDup = existing.some(item =>
      (leadData.emailUid && item.emailUid === leadData.emailUid) ||
      (leadData.query_id && item.query_id === leadData.query_id) ||
      (item.buyer?.phone && leadData.buyer?.phone &&
        leadData.buyer.phone !== 'N/A' &&
        item.buyer.phone === leadData.buyer.phone &&
        item.product?.name === leadData.product?.name) ||
      (item.subject && leadData.subject &&
        item.subject === leadData.subject &&
        (item.buyer?.email || '') === (leadData.buyer?.email || '') &&
        item.product?.name === leadData.product?.name)
    );
    if (!isDup) {
      existing.unshift(leadData);
      fs.writeFileSync(LEADS_FILE, JSON.stringify(existing, null, 2));
      console.log(`📁 ${c.cyan}Cached lead locally in leads_cache.json for website display (UID: ${leadData.emailUid || 'N/A'})${c.reset}`);
    } else {
      console.log(`ℹ️  Inquiry for "${leadData.product?.name}" from ${leadData.buyer?.name} is already registered. Skipping duplicate.`);
    }
  } catch (err) {
    console.error('Local cache error:', err.message);
  }
}

// Helper to log every sent auto-reply for display in the dashboard
function saveSentReplyToCache(replyData) {
  try {
    let existing = [];
    if (fs.existsSync(SENT_REPLIES_FILE)) {
      const raw = fs.readFileSync(SENT_REPLIES_FILE, 'utf8');
      existing = JSON.parse(raw || '[]');
    }
    existing.unshift(replyData);
    // Keep last 200 sent replies
    if (existing.length > 200) existing = existing.slice(0, 200);
    fs.writeFileSync(SENT_REPLIES_FILE, JSON.stringify(existing, null, 2));
  } catch (_) { }
}

// Helper to maintain a rolling list of the last 10 inbox emails from ANY sender
// (Newest first; when a new email arrives, the 10th oldest is dropped)
function updateRecentEmailsCache(newEntries = []) {
  try {
    let existing = [];
    if (fs.existsSync(RECENT_EMAILS_FILE)) {
      try {
        existing = JSON.parse(fs.readFileSync(RECENT_EMAILS_FILE, 'utf8') || '[]');
        if (!Array.isArray(existing)) existing = [];
      } catch (_) {
        existing = [];
      }
    }

    const byKey = new Map();
    for (const item of [...newEntries, ...existing]) {
      const key = item.uid ? `uid:${item.uid}` : `${item.from}|${item.subject}|${item.date}`;
      if (!byKey.has(key)) {
        byKey.set(key, item);
      }
    }

    const merged = Array.from(byKey.values());
    merged.sort((a, b) => {
      const uidDiff = (Number(b.uid) || 0) - (Number(a.uid) || 0);
      if (uidDiff !== 0) return uidDiff;
      return new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime();
    });

    const top10 = merged.slice(0, 10);
    fs.writeFileSync(RECENT_EMAILS_FILE, JSON.stringify(top10, null, 2));
  } catch (_) { }
}

// ----------------------------------------------------------------------
// 🧹 Complete Email Body Extractor & Noise Cleaner (Plain + HTML)
// ----------------------------------------------------------------------
function htmlToCleanText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<(?:td|th)\b[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#8377;|&rsquo;/gi, '₹')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractFullEmailBody(parsed, rawFallback = '') {
  const plainText = (parsed?.text || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  const htmlText = htmlToCleanText(parsed?.html);

  // Many IndiaMART / B2B emails put only "Dear User" in text/plain and the full enquiry in text/html.
  // Always pick the richer/longer body so the complete email is never truncated to "Dear User".
  if (htmlText && (plainText.length < 150 || htmlText.length > plainText.length * 1.25)) {
    return htmlText;
  }
  return plainText || htmlText || String(rawFallback || '').trim();
}

function cleanEmailNoiseForAI(rawBody) {
  let text = (rawBody || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\[image(?::[^\]]*)?\]/gi, '')
    .replace(/https?:\/\/\S{40,}/g, '')
    .replace(/mailto:\S+/gi, (m) => m.replace(/^mailto:/i, ''))
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Remove common IndiaMART / email footer boilerplate while preserving Regards + contact details
  text = text
    .replace(/(?:^|\n)\s*(?:Download IndiaMART App|Get IndiaMART App|Please do not reply to this (?:automated )?email|This is an automated (?:email|message)|To unsubscribe|Click here to unsubscribe|Copyright\s*©)[\s\S]*$/i, '')
    .trim();

  return text.slice(0, 6000);
}

// ----------------------------------------------------------------------
// 🤖 Primary AI Email Extractor (Gemini 3.5 Flash-Lite -> JSON)
// ----------------------------------------------------------------------
async function extractEnquiryWithGemini(rawBody, senderClean, subjectClean, uid = null) {
  if (!GEMINI_API_KEY) {
    return { success: false, fallbackNeeded: true, error: 'GEMINI_API_KEY not configured' };
  }

  // Clean useless tracking links/boilerplate while keeping the complete enquiry + Regards section
  const compactBody = cleanEmailNoiseForAI(rawBody);

  const prompt = `Extract the B2B buyer product enquiry from this email into strict JSON.
This email is a valid product enquiry. Return ONLY a JSON object with these exact keys:
{
  "buyerName": string,
  "buyerCompany": string,
  "buyerEmail": string,
  "buyerPhone": string,
  "city": string,
  "state": string,
  "country": string,
  "memberSince": string,
  "productsOfInterest": string,
  "productName": string,
  "quantity": string,
  "grade": string,
  "orderValue": string,
  "requirementType": string,
  "enquiredProductsList": string[]
}
Rules:
- Extract buyerName and buyerPhone accurately (often right after "Regards," or in Buyer Details).
- Extract the exact productName (from body or from the Subject like "Enquiry for <productName> from ..."; strip any price/unit like "- Rs 815 / Litre").
- Leave unknown string fields as "".

From: ${senderClean}
Subject: ${subjectClean}
Body:
${compactBody}`;

  const modelsToTry = [GEMINI_PRIMARY_MODEL, 'gemini-3.5-flash'].filter((v, i, a) => v && a.indexOf(v) === i);

  for (const model of modelsToTry) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0
            }
          })
        }
      );
      clearTimeout(timeoutId);

      const apiData = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = apiData?.error?.message || `HTTP ${res.status}`;
        console.log(`${c.yellow}⚠️  Gemini (${model}) notice: ${errMsg}${c.reset}`);
        continue;
      }

      const rawText = apiData?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (!rawText) continue;

      const parsedJson = JSON.parse(rawText);

      let cleanProd = (parsedJson.productName || '').trim();
      if (!cleanProd && subjectClean) {
        const subjMatch = subjectClean.match(/Enquiry\s+(?:for|regarding|about)?\s*(.*?)\s+(?:from|by)\b/i) ||
          subjectClean.match(/Enquiry\s+(?:for|regarding|about)?\s*(.*)$/i);
        if (subjMatch && subjMatch[1]) {
          cleanProd = cleanProductName(subjMatch[1].trim()) || subjMatch[1].trim();
        }
      }
      if (!cleanProd) {
        // Let fallback local parser handle it if Gemini couldn't find a product name
        continue;
      }

      const enqList = Array.isArray(parsedJson.enquiredProductsList) && parsedJson.enquiredProductsList.length > 0
        ? parsedJson.enquiredProductsList.map(s => String(s).trim()).filter(Boolean)
        : [cleanProd];

      const summaryParts = [
        parsedJson.quantity ? `Quantity: ${parsedJson.quantity}` : '',
        parsedJson.grade ? `Grade: ${parsedJson.grade}` : '',
        parsedJson.orderValue ? `Probable Value: ${parsedJson.orderValue}` : '',
        parsedJson.requirementType ? `Requirement Type: ${parsedJson.requirementType}` : ''
      ].filter(Boolean);

      return {
        success: true,
        source: `Gemini (${model})`,
        data: {
          query_id: uid ? `IMQ_UID_${uid}` : `IMQ${Math.floor(100000000 + Math.random() * 900000000)}`,
          timestamp: new Date().toISOString(),
          lead_source: 'IndiaMART Email Ingestion (Gemini AI)',
          buyer: {
            name: (parsedJson.buyerName || '').trim() || 'IndiaMART Buyer',
            company: (parsedJson.buyerCompany || '').trim() || (parsedJson.memberSince ? `IndiaMART Member (${parsedJson.memberSince})` : 'IndiaMART Verified Buyer'),
            email: (parsedJson.buyerEmail || '').trim() || (senderClean.toLowerCase().includes('indiamart.com') ? '' : (senderClean.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] || '')),
            phone: (parsedJson.buyerPhone || '').trim() || 'N/A',
            location: {
              city: (parsedJson.city || '').trim() || 'N/A',
              state: (parsedJson.state || '').trim(),
              country: (parsedJson.country || '').trim() || 'India'
            },
            memberSince: (parsedJson.memberSince || '').trim(),
            productsOfInterest: (parsedJson.productsOfInterest || '').trim()
          },
          product: {
            name: cleanProd,
            category: 'IndiaMART Product Inquiry',
            quantity: (parsedJson.quantity || '').trim() || 'As required',
            grade: (parsedJson.grade || '').trim(),
            orderValue: (parsedJson.orderValue || '').trim(),
            requirementType: (parsedJson.requirementType || '').trim(),
            requirement_details: summaryParts.join(' • ') || 'Details as specified in email enquiry'
          },
          enquiredProductsList: enqList,
          status: { is_new: true, is_verified: true }
        }
      };
    } catch (err) {
      console.log(`${c.yellow}⚠️  Gemini (${model}) error: ${err.message}${c.reset}`);
    }
  }

  return { success: false, fallbackNeeded: true, error: 'All Gemini models failed; falling back to local parser.' };
}

// Synchronous in-memory lock to guarantee each email UID/signature is processed strictly once
const inFlightUids = new Set();
const inFlightSignatures = new Set();

// ----------------------------------------------------------------------
// 📖 Print Full Email Content & Parse in Terminal
// ----------------------------------------------------------------------
async function displayAndProcessEmail(rawBody, senderRaw, subjectRaw, dateRaw, uid = null) {
  const senderClean = (senderRaw || '').trim();
  const subjectClean = (subjectRaw || '(No Subject)').trim();
  const dateClean = dateRaw ? new Date(dateRaw).toLocaleString() : new Date().toLocaleString();
  const sigKey = `${senderClean.toLowerCase()}|${subjectClean.toLowerCase()}`;

  if ((uid && inFlightUids.has(uid)) || inFlightSignatures.has(sigKey)) {
    console.log(`[${getTs()}] ⏭️  SKIPPED: Email (UID: ${uid || 'N/A'}) is already being processed or already completed.`);
    return false;
  }
  if (uid) inFlightUids.add(uid);
  inFlightSignatures.add(sigKey);

  console.log(`\n${c.magenta}================================================================================${c.reset}`);
  console.log(`[${getTs()}] 📬 ${c.bold}${c.inverse} EMAIL RECEIVED & DISPLAYED IN TERMINAL ${c.reset} ${uid ? `(UID: ${uid})` : ''}`);
  console.log(`${c.magenta}--------------------------------------------------------------------------------${c.reset}`);
  console.log(`${c.bold}FROM   :${c.reset} ${c.yellow}${senderClean}${c.reset}`);
  console.log(`${c.bold}SUBJECT:${c.reset} ${c.white}${c.bold}${subjectClean}${c.reset}`);
  console.log(`${c.bold}DATE   :${c.reset} ${dateClean}`);
  console.log(`${c.cyan}----------------------------- FULL EMAIL MESSAGE BODY --------------------------${c.reset}`);
  console.log(rawBody ? rawBody.trim() : `${c.gray}(Empty message body)${c.reset}`);
  console.log(`${c.cyan}--------------------------------------------------------------------------------${c.reset}`);

  // Skip our own outgoing/self emails so we never re-ingest auto-replies
  if (SELLER_EMAIL && senderClean.toLowerCase().includes(SELLER_EMAIL.toLowerCase())) {
    console.log(`[${getTs()}] ${c.gray}⏭️  SKIPPED: Email is from own mailbox (${SELLER_EMAIL})${c.reset}`);
    return false;
  }

  // Process emails whose subject starts with "Enquiry" OR emails from test sender 25128067@pvgcoet.ac.in
  const isEnquirySubject = /^(?:fwd:\s*|re:\s*)*enquiry\b/i.test(subjectClean);
  const isTestSender = senderClean.toLowerCase().includes('25128067@pvgcoet.ac.in');

  if (!isEnquirySubject && !isTestSender) {
    console.log(`[${getTs()}] ${c.red}⏭️  FILTER VERDICT: SKIPPED (Subject "${subjectClean}" does not start with "Enquiry" and sender is not 25128067@pvgcoet.ac.in)${c.reset}`);
    console.log(`${c.magenta}================================================================================${c.reset}\n`);
    return false;
  }

  console.log(`[${getTs()}] ${c.green}${c.bold}🎯 FILTER VERDICT: MATCH! Enquiry email recognized (${senderClean}). Processing lead...${c.reset}`);

  // Pre-check UID against deleted/cached leads BEFORE calling Gemini so zero tokens are wasted on duplicates
  const preQueryId = uid ? `IMQ_UID_${uid}` : null;
  if (isLeadDeleted({ emailUid: uid, query_id: preQueryId })) {
    console.log(`ℹ️ Lead (${preQueryId || uid || 'N/A'}) was previously deleted by user. Skipping duplicate re-processing.`);
    console.log(`${c.magenta}================================================================================${c.reset}\n`);
    return false;
  }
  if (uid && fs.existsSync(LEADS_FILE)) {
    try {
      const cachedLeads = JSON.parse(fs.readFileSync(LEADS_FILE, 'utf8') || '[]');
      if (cachedLeads.some(item => item.emailUid === uid || (preQueryId && item.query_id === preQueryId))) {
        console.log(`ℹ️  Lead (UID: ${uid}) already cached. Skipping duplicate.`);
        return false;
      }
    } catch (_) { }
  }

  // Primary Approach: Gemini AI Extraction (returns 100% structured data)
  let parseResult = await extractEnquiryWithGemini(rawBody, senderClean, subjectClean, uid);
  if (parseResult.success) {
    console.log(`[${getTs()}] ${c.green}🤖 Extracted enquiry data via ${parseResult.source}${c.reset}`);
  } else {
    // Fallback Approach: Local Regex Parser (only used if Gemini is unavailable or fails)
    console.log(`[${getTs()}] ${c.yellow}↩️  Using fallback local parser (${parseResult.error})${c.reset}`);
    parseResult = parseIndiaMartEmail(rawBody, senderClean, ALLOWED_SENDERS, subjectClean);
    if (!parseResult.success) {
      console.log(`[${getTs()}] ${c.red}❌ Parser Alert: ${parseResult.error}${c.reset}`);
      console.log(`${c.magenta}================================================================================${c.reset}\n`);
      return false;
    }
  }

  const lead = parseResult.data;
  // Deterministic query_id based on email UID so the same email never creates duplicate entries
  if (uid) {
    lead.emailUid = uid;
    lead.query_id = `IMQ_UID_${uid}`;
  }

  if (isLeadDeleted({ ...lead, emailUid: uid })) {
    console.log(`ℹ️ Lead (${lead.query_id || uid || 'N/A'}) was previously deleted by user. Skipping duplicate re-processing.`);
    console.log(`${c.magenta}================================================================================${c.reset}\n`);
    return false;
  }

  // Check if this email/lead was already cached before sending auto-reply (ensures strictly 1 time processing)
  if (fs.existsSync(LEADS_FILE)) {
    try {
      const cachedLeads = JSON.parse(fs.readFileSync(LEADS_FILE, 'utf8') || '[]');
      const alreadyCached = cachedLeads.some(item =>
        (uid && item.emailUid === uid) ||
        (lead.query_id && item.query_id === lead.query_id) ||
        (item.subject && subjectClean && item.subject === subjectClean &&
          (item.buyer?.email || '') === (lead.buyer?.email || '') &&
          item.product?.name === lead.product?.name)
      );
      if (alreadyCached) {
        console.log(`ℹ️  Lead (UID: ${uid || 'N/A'} | "${lead.product?.name}") already processed once. Skipping duplicate.`);
        return false;
      }
    } catch (_) { }
  }
  console.log(`\n${c.green}📋 EXTRACTED CRM LEAD INFORMATION:${c.reset}`);
  console.log(`     • ${c.bold}Product Name   :${c.reset} ${c.cyan}${lead.product?.name}${c.reset}`);
  console.log(`     • ${c.bold}Required Qty   :${c.reset} ${lead.product?.quantity || 'N/A'}`);
  console.log(`     • ${c.bold}Buyer Name     :${c.reset} ${lead.buyer?.name || 'Customer'}`);
  console.log(`     • ${c.bold}Company        :${c.reset} ${lead.buyer?.company || 'IndiaMART Buyer'}`);
  console.log(`     • ${c.bold}Mobile Phone   :${c.reset} ${c.green}${lead.buyer?.phone || 'N/A'}${c.reset}`);
  console.log(`     • ${c.bold}Location       :${c.reset} ${lead.buyer?.location?.city}, ${lead.buyer?.location?.state}`);
  console.log(`     • ${c.bold}Order Value    :${c.reset} ${lead.product?.orderValue || 'N/A'}`);
  console.log(`     • ${c.bold}Requirement    :${c.reset} ${lead.product?.requirement_details}`);

  console.log(`\n💬 ${c.bold}WhatsApp Bot Status:${c.reset} ${c.green}Auto-reply template & catalog photo ready for ${lead.buyer?.phone}${c.reset}`);

  // 3. ── AUTO EMAIL REPLY ──
  if (AUTO_REPLY_ENABLED) {
    let replyTo = '';
    if (lead.buyer?.email && lead.buyer.email.includes('@')) {
      const isSystemSender = ALLOWED_SENDERS.some(s => lead.buyer.email.toLowerCase() === s.toLowerCase());
      if (!isSystemSender) {
        replyTo = lead.buyer.email;
      }
    }

    if (!replyTo && senderClean.includes('@')) {
      if (!senderClean.toLowerCase().includes('indiamart.com')) {
        replyTo = senderClean.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] || '';
      }
    }

    if (replyTo && !replyTo.toLowerCase().includes('buyershelpdesk@indiamart.com')) {
      await sendAutoReplyEmail(replyTo, lead, subjectClean).catch(err =>
        console.log(`${c.yellow}⚠️  Auto-reply email could not be sent: ${err.message}${c.reset}`)
      );
    } else {
      console.log(`ℹ️  No buyer personal email found to auto-reply to (sender was ${senderClean}). Skipping automated reply.`);
    }
  } else {
    console.log(`ℹ️  Auto email reply is disabled (set AUTO_REPLY_EMAIL_ENABLED=true in .env to enable).`);
  }

  // Cache locally for instant UI sync on website
  saveLeadToCache({
    ...lead,
    subject: subjectClean,
    emailUid: uid,
    receivedAt: dateClean
  });

  console.log(`${c.magenta}================================================================================${c.reset}\n`);
  return true;
}

// ----------------------------------------------------------------------
// 🤖 Semantic Catalog Matcher (Gemini AI Primary -> Local Scorer Fallback)
// ----------------------------------------------------------------------
async function matchCatalogWithGemini(enquiredList = [], allProducts = [], fallbackProductName = '') {
  if (!GEMINI_API_KEY || allProducts.length === 0 || enquiredList.length === 0) {
    return null; // Signals caller to use local fallback
  }

  // Send ONLY product index + name (no specs/descriptions/IDs) to keep token usage minimal even for large catalogs
  const compactCatalogLines = allProducts.map((p, idx) => `${idx}: ${p.name}`).join('\n');

  const cleanedEnquiries = enquiredList.map(item => {
    const cleaned = cleanProductName(item);
    return cleaned || (fallbackProductName ? cleanProductName(fallbackProductName) : item) || item;
  }).filter(Boolean);

  if (cleanedEnquiries.length === 0) return [];

  const prompt = `Match each enquired product to the best Seller Catalog item index (0-based), ignoring brand differences or using synonyms/abbreviations (e.g. "Diesel Exhaust Fluid"/"AdBlue" -> "Tata Genuine DEF (Diesel Exhaust Fluid)"; "Electrode" -> "D&H Secheron Hardfacing Electrode").
If NO catalog item genuinely matches, set matchedIndex to null.

Return ONLY JSON:
{"matches":[{"enquiredItem":string,"matchedIndex":number|null}]}

Enquired: ${JSON.stringify(cleanedEnquiries)}

Catalog:
${compactCatalogLines}`;

  const modelsToTry = [GEMINI_PRIMARY_MODEL, 'gemini-3.5-flash'].filter((v, i, a) => v && a.indexOf(v) === i);

  for (const model of modelsToTry) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0
            }
          })
        }
      );
      clearTimeout(timeoutId);

      if (!res.ok) continue;
      const apiData = await res.json().catch(() => ({}));
      const rawText = apiData?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      if (!rawText) continue;

      const parsed = JSON.parse(rawText);
      const matchRows = Array.isArray(parsed?.matches) ? parsed.matches : [];
      const results = [];
      const seenIds = new Set();

      for (const row of matchRows) {
        const idx = row?.matchedIndex;
        if (idx === null || idx === undefined || typeof idx !== 'number' || !allProducts[idx]) {
          console.log(`${c.yellow}✘ AI Matcher: No catalog match for "${row?.enquiredItem || 'item'}"${c.reset}`);
          continue;
        }
        const foundProd = allProducts[idx];
        const prodKey = foundProd.id || foundProd.name;
        if (foundProd && !seenIds.has(prodKey)) {
          seenIds.add(prodKey);
          results.push({ catalogProduct: foundProd, enquiredItem: row.enquiredItem || foundProd.name });
          console.log(`${c.green}🤖 AI Matched "${row.enquiredItem}" → "${foundProd.name}"${c.reset}`);
        }
      }

      return results;
    } catch (err) {
      console.log(`${c.yellow}⚠️  AI Catalog Matcher (${model}) notice: ${err.message}${c.reset}`);
    }
  }

  return null; // Fallback to local scorer
}

// ----------------------------------------------------------------------
// 🖼️  Catalog Matcher — matches buyer's enquired products against catalog
// ----------------------------------------------------------------------
async function matchEnquiredProductsToCatalog(enquiredList = [], fallbackProductName = '') {
  try {
    let allProducts = [];

    // Read from local products_cache.json (synced by frontend)
    if (fs.existsSync(PRODUCTS_FILE)) {
      try {
        const raw = fs.readFileSync(PRODUCTS_FILE, 'utf8');
        const cached = JSON.parse(raw || '[]');
        if (Array.isArray(cached) && cached.length > 0) {
          allProducts = cached;
          console.log(`${c.cyan}📋 Loaded ${allProducts.length} catalog products from products_cache.json${c.reset}`);
        }
      } catch (_) { }
    }

    if (allProducts.length === 0) {
      console.log(`${c.yellow}⚠️  Catalog is empty — sync products from the dashboard first.${c.reset}`);
      return [];
    }

    // Primary: Semantic AI Matching via Gemini (handles brand differences, synonyms, acronyms)
    const aiMatches = await matchCatalogWithGemini(enquiredList, allProducts, fallbackProductName);
    if (aiMatches !== null) {
      console.log(`${c.cyan}📦 AI Matcher: ${aiMatches.length}/${enquiredList.length} enquired products matched in catalog.${c.reset}`);
      return aiMatches;
    }

    console.log(`${c.yellow}↩️  AI Matcher unavailable; using local token/acronym matcher fallback...${c.reset}`);

    const normalize = str => (str || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').trim();

    // Helper: fuzzy match between words (handles 1 char typos, e.g. "disel" vs "diesel")
    const wordsSimilar = (w1, w2) => {
      if (w1 === w2) return true;
      if (w1.length > 3 && w2.length > 3) {
        if (w1.includes(w2) || w2.includes(w1)) return true;
        if (Math.abs(w1.length - w2.length) <= 1) {
          let diff = 0, i = 0, j = 0;
          while (i < w1.length && j < w2.length) {
            if (w1[i] !== w2[j]) {
              diff++;
              if (diff > 1) return false;
              if (w1.length > w2.length) i++;
              else if (w2.length > w1.length) j++;
              else { i++; j++; }
            } else {
              i++; j++;
            }
          }
          return true;
        }
      }
      return false;
    };

    // For each enquired item, find the best matching catalog product
    const matchedCatalogProducts = [];
    const seenIds = new Set();

    for (const enquiredItem of enquiredList) {
      // 1. Strip price, currency, quantity, and unit suffixes using cleanProductName
      // e.g. "Industrial Paint- ₹ 815 / Litre" -> "Industrial Paint"
      let cleanEnquiryName = cleanProductName(enquiredItem);

      // If cleanEnquiryName was only a price string or empty, fallback to fallbackProductName
      if (!cleanEnquiryName && fallbackProductName) {
        cleanEnquiryName = cleanProductName(fallbackProductName);
      }
      if (!cleanEnquiryName) cleanEnquiryName = enquiredItem;

      // Stripped representation without any spaces, casing, or punctuation
      // e.g. "Industrial Paint" -> "industrialpaint"
      const enqCleanNorm = stripForComparison(cleanEnquiryName);
      const enqTokens = normalizeTokens(cleanEnquiryName).split(/\s+/).filter(t => t.length > 1);
      if (enqCleanNorm.length === 0 && enqTokens.length === 0) continue;

      let best = null, bestScore = 0;
      // 0. Acronym and alias expansions (e.g. DEF <-> Diesel Exhaust Fluid)
      const ACRONYM_PAIRS = [
        ['def', 'diesel exhaust fluid'],
        ['def', 'diesel exhaust fluids'],
        ['def', 'disel exhaust fluid'],
        ['adblue', 'diesel exhaust fluid'],
        ['adblue', 'def']
      ];

      // Helper: stem word (e.g. "electrodes" -> "electrode", "paints" -> "paint")
      const stemWord = w => (w || '').toLowerCase().replace(/s$/i, '').replace(/es$/i, '').replace(/ing$/i, '');

      for (const prod of allProducts) {
        const prodCleanNorm = stripForComparison(prod.name);
        const prodTokens = normalizeTokens(prod.name).split(/\s+/).filter(t => t.length > 1);
        const prodStems = prodTokens.map(stemWord);
        const haystack = `${normalizeTokens(prod.name)} ${normalizeTokens(prod.group || '')} ${normalizeTokens(prod.specs)} ${normalizeTokens(prod.description)}`;
        const haystackCleanNorm = stripForComparison(haystack);

        let score = 0;

        // Check acronyms / aliases per product
        for (const [shortForm, longForm] of ACRONYM_PAIRS) {
          const longNorm = stripForComparison(longForm);
          if ((enqCleanNorm === shortForm || enqCleanNorm.includes(shortForm)) && prodCleanNorm.includes(longNorm)) {
            score += 90;
          } else if (enqCleanNorm.includes(longNorm) && (prodCleanNorm.includes(shortForm) || prodTokens.includes(shortForm) || haystackCleanNorm.includes(shortForm))) {
            score += 90;
          }
        }

        // 1. Exact match ignoring case, spaces, and punctuation
        if (prodCleanNorm === enqCleanNorm && enqCleanNorm.length > 0) {
          score += 100;
        }
        // 2. Substring containment: Handles generic inquiries (e.g. "Electrode" in "D&H Secheron Hardfacing Electrode"
        // or "Diesel Exhaust Fluid" in "Tata Genuine DEF (Diesel Exhaust Fluid)")
        else if (prodCleanNorm.includes(enqCleanNorm) || enqCleanNorm.includes(prodCleanNorm)) {
          if (prodCleanNorm.startsWith(enqCleanNorm) || enqCleanNorm.startsWith(prodCleanNorm)) {
            score += 85;
          } else {
            score += 75;
          }
        }
        // 3. Haystack (specs/description/group) contains the enquired product name
        else if (haystackCleanNorm.includes(enqCleanNorm)) {
          score += 55;
        }

        // 4. Token & Stem matching (handles singular/plural, brand prefixes, extra specs)
        let matchedTokensCount = 0;
        for (const token of enqTokens) {
          const tStem = stemWord(token);
          if (prodTokens.includes(token) || prodCleanNorm.includes(token)) {
            score += 20;
            matchedTokensCount++;
          } else if (prodStems.includes(tStem) || prodCleanNorm.includes(tStem)) {
            score += 18;
            matchedTokensCount++;
          } else if (prodTokens.some(pt => wordsSimilar(token, pt))) {
            score += 15;
            matchedTokensCount++;
          } else if (haystack.includes(token) || haystack.includes(tStem)) {
            score += 10;
            matchedTokensCount++;
          }
        }

        // Bonus if all tokens in the enquiry match
        if (enqTokens.length > 0 && matchedTokensCount === enqTokens.length) {
          score += 30;
        }

        if (score > bestScore && score >= 15) {
          bestScore = score;
          best = prod;
        }
      }

      if (best && !seenIds.has(best.id)) {
        seenIds.add(best.id);
        matchedCatalogProducts.push({ catalogProduct: best, enquiredItem: cleanEnquiryName || enquiredItem });
        console.log(`${c.green}✔ Matched "${enquiredItem}" → "${best.name}" (score: ${bestScore})${c.reset}`);
      } else if (!best) {
        console.log(`${c.yellow}✘ No catalog match for: "${enquiredItem}"${c.reset}`);
      }
    }

    console.log(`${c.cyan}📦 ${matchedCatalogProducts.length}/${enquiredList.length} enquired products matched in catalog.${c.reset}`);
    return matchedCatalogProducts;
  } catch (err) {
    console.log(`${c.yellow}⚠️  Catalog match error: ${err.message}${c.reset}`);
    return [];
  }
}

// ----------------------------------------------------------------------
// 📥 Download Image as Buffer — follows redirects & hardened against socket errors
// ----------------------------------------------------------------------
function downloadImageBuffer(imageUrl, maxRedirects = 4) {
  return new Promise((resolve) => {
    if (!imageUrl || !imageUrl.startsWith('http')) { resolve(null); return; }

    function fetchImg(currUrl, hops) {
      if (hops <= 0) { resolve(null); return; }
      const protocol = currUrl.startsWith('https') ? https : http;
      let settled = false;
      const done = (val) => { if (!settled) { settled = true; resolve(val); } };

      let req;
      try {
        req = protocol.get(currUrl, { timeout: 12000 }, (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
            res.resume();
            try {
              const nextUrl = new URL(res.headers.location, currUrl).toString();
              fetchImg(nextUrl, hops - 1);
            } catch (_) { done(null); }
            return;
          }
          if (res.statusCode !== 200) { res.resume(); done(null); return; }
          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            const contentType = res.headers['content-type'] || 'image/jpeg';
            done({ buffer: Buffer.concat(chunks), contentType });
          });
          res.on('error', () => done(null));
        });
        req.setTimeout(12000, () => { req.destroy(); done(null); });
        req.on('error', () => {
          if (req && !req.destroyed) req.destroy();
          done(null);
        });
      } catch (_) { done(null); }
    }

    fetchImg(imageUrl.trim(), maxRedirects);
  });
}

// ----------------------------------------------------------------------
// 📄 Download PDF Brochure Buffer (Handles Google Drive links & HTTP 301/302 redirects)
// ----------------------------------------------------------------------
function normalizePdfUrl(url) {
  if (!url || typeof url !== 'string') return '';
  let u = url.trim();
  // Automatically convert Google Drive share links into direct export download URLs
  const gdMatch = u.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) || u.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (u.includes('drive.google.com') && gdMatch && gdMatch[1]) {
    return `https://drive.google.com/uc?export=download&id=${gdMatch[1]}`;
  }
  return u;
}

function downloadPdfBuffer(pdfUrl, maxRedirects = 5) {
  return new Promise((resolve) => {
    const targetUrl = normalizePdfUrl(pdfUrl);
    if (!targetUrl || !targetUrl.startsWith('http')) { resolve(null); return; }

    function fetchUrl(currUrl, hops) {
      if (hops <= 0) { resolve(null); return; }
      try {
        const parsed = new URL(currUrl);
        const protocol = parsed.protocol === 'https:' ? https : http;
        let settled = false;
        const done = (val) => { if (!settled) { settled = true; resolve(val); } };

        const req = protocol.get(currUrl, { timeout: 15000 }, (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
            res.resume();
            try {
              const nextUrl = new URL(res.headers.location, currUrl).toString();
              fetchUrl(nextUrl, hops - 1);
            } catch (_) { done(null); }
            return;
          }
          if (res.statusCode !== 200) { res.resume(); done(null); return; }
          const chunks = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('end', () => {
            const buffer = Buffer.concat(chunks);
            const contentType = res.headers['content-type'] || 'application/pdf';
            done({ buffer, contentType });
          });
          res.on('error', () => done(null));
        });
        req.setTimeout(15000, () => { req.destroy(); done(null); });
        req.on('error', () => {
          if (req && !req.destroyed) req.destroy();
          done(null);
        });
      } catch (_) { resolve(null); }
    }

    fetchUrl(targetUrl, maxRedirects);
  });
}

// ----------------------------------------------------------------------
// 📨 Send one professional product email (called once per matched catalog product)
// ----------------------------------------------------------------------
async function sendProductReplyEmail(transporter, toEmail, buyerName, prod, cidMap, attachmentsForProd, fallbackTransporter = null) {
  // Build inline image rows for this product (CIDs + fallback URLs so every image renders)
  const prodKey = prod.id || prod.name || 'prod';
  const entry = cidMap[prodKey] || cidMap[prod.id] || [];
  // Each source already contains a cid: reference or a direct image URL.
  const imgSources = Array.isArray(entry) ? entry : [];

  if (imgSources.length === 0) {
    const extraList = Array.isArray(prod.extraImageUrls)
      ? prod.extraImageUrls.filter(u => u && u.startsWith('http'))
      : (typeof prod.extraImageUrls === 'string'
        ? prod.extraImageUrls.split(/[,\n]+/).map(s => s.trim()).filter(u => u.startsWith('http'))
        : []);
    if (prod.imageUrl) imgSources.push(prod.imageUrl);
    imgSources.push(...extraList);
  }

  const imageRowsHtml = imgSources.length > 0
    ? imgSources.map(src =>
      `<tr><td align="center" style="padding:6px 0">
          <img src="${src}" alt="${prod.name}"
            style="width:100%;max-width:480px;height:auto;border-radius:6px;
                   border:1px solid #e2e8f0;display:block;margin:0 auto" />
        </td></tr>`
    ).join('')
    : '';

  const htmlBody = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>${prod.name} — Balaji Enterprises</title>
</head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1e293b">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f8fafc;padding:16px 8px">
<tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" border="0"
  style="max-width:560px;background:#ffffff;border-radius:10px;overflow:hidden;
         border:1px solid #e2e8f0;box-shadow:0 1px 4px rgba(0,0,0,0.05)">

  <!-- HEADER -->
  <tr>
    <td style="background:#0f172a;padding:18px 22px">
      <div style="font-size:18px;font-weight:700;color:#ffffff;line-height:1.2;letter-spacing:-0.2px">
        Balaji Enterprises
      </div>
      <div style="font-size:12px;color:#94a3b8;margin-top:3px">
        Industrial Products &amp; Services &nbsp;|&nbsp; Nagpur
      </div>
    </td>
  </tr>

  <!-- GREETING -->
  <tr>
    <td style="padding:20px 22px 14px">
      <p style="margin:0 0 10px;font-size:15px;line-height:1.5;color:#0f172a">
        Dear <strong>${buyerName}</strong>,
      </p>
      <p style="margin:0;font-size:14px;color:#475569;line-height:1.6">
        Thank you for your enquiry. We are pleased to share the details of <strong style="color:#0f172a">${prod.name}</strong> from our catalog. Please find the product information below:
      </p>
    </td>
  </tr>

  <!-- PRODUCT IMAGES -->
  ${imageRowsHtml ? `
  <tr>
    <td style="padding:0 22px 14px">
      <table width="100%" cellpadding="0" cellspacing="0" border="0">
        ${imageRowsHtml}
      </table>
    </td>
  </tr>` : ''}

  <!-- PRODUCT DETAILS TABLE -->
  <tr>
    <td style="padding:0 22px 18px">
      <table width="100%" cellpadding="0" cellspacing="0" border="0"
        style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;
               font-size:14px;border-collapse:collapse">
        <tr>
          <td colspan="2"
            style="background:#f1f5f9;padding:10px 14px;
                   font-size:13px;font-weight:700;color:#0f172a;border-bottom:1px solid #e2e8f0">
            Product Specifications
          </td>
        </tr>
        <tr>
          <td style="padding:10px 14px;background:#f8fafc;color:#64748b;
                     width:36%;border-bottom:1px solid #e2e8f0;
                     vertical-align:top;font-size:13px">
            Product
          </td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;
                     font-weight:700;color:#0f172a;font-size:14px">
            ${prod.name}
          </td>
        </tr>
        ${prod.group ? `
        <tr>
          <td style="padding:10px 14px;background:#f8fafc;color:#64748b;
                     border-bottom:1px solid #e2e8f0;vertical-align:top;font-size:13px">
            Category / Group
          </td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;
                     color:#0f172a;font-weight:600;font-size:13px">
            ${prod.group}
          </td>
        </tr>` : ''}
        <tr>
          <td style="padding:10px 14px;background:#f8fafc;color:#64748b;
                     border-bottom:1px solid #e2e8f0;vertical-align:top;font-size:13px">
            Price
          </td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0">
            <span style="font-size:16px;font-weight:700;color:#15803d">${prod.price}</span>
            <span style="font-size:12px;color:#64748b;margin-left:4px">
              ${prod.unit || 'per unit'}
            </span>
          </td>
        </tr>
        ${prod.specs ? `
        <tr>
          <td style="padding:10px 14px;background:#f8fafc;color:#64748b;
                     border-bottom:1px solid #e2e8f0;vertical-align:top;font-size:13px">
            Specifications
          </td>
          <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;
                     color:#334155;line-height:1.5">
            ${prod.specs}
          </td>
        </tr>` : ''}
        ${prod.description ? `
        <tr>
          <td style="padding:10px 14px;background:#f8fafc;color:#64748b;
                     vertical-align:top;font-size:13px">
            Description
          </td>
          <td style="padding:10px 14px;color:#475569;line-height:1.6">
            ${prod.description}
          </td>
        </tr>` : ''}
      </table>
    </td>
  </tr>

  ${prod.pdfUrl ? `
  <!-- PRODUCT PDF BROCHURE / CATALOGUE -->
  <tr>
    <td style="padding:0 22px 18px">
      <table width="100%" cellpadding="0" cellspacing="0" border="0"
        style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:12px 16px">
        <tr>
          <td style="vertical-align:middle;padding-right:12px">
            <div style="font-size:14px;font-weight:700;color:#166534;line-height:1.4">
              📄 Official Product Catalogue / Brochure Attached
            </div>
            <div style="font-size:12px;color:#15803d;margin-top:3px;line-height:1.4">
              Detailed specifications and technical data sheet are attached as a PDF to this email.
            </div>
          </td>
          <td align="right" style="vertical-align:middle;white-space:nowrap">
            <a href="${prod.pdfUrl}" target="_blank"
              style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;font-weight:700;font-size:12px;padding:8px 14px;border-radius:6px">
              View Online PDF &rarr;
            </a>
          </td>
        </tr>
      </table>
    </td>
  </tr>` : ''}

  <!-- CLOSING NOTE -->
  <tr>
    <td style="padding:0 22px 18px">
      <p style="margin:0;font-size:14px;color:#475569;line-height:1.6">
        Please feel free to contact us for bulk inquiries, orders, or any questions. We look forward to doing business with you.
      </p>
    </td>
  </tr>

  <!-- SIGNATURE & CONTACT -->
  <tr>
    <td style="padding:0 22px 24px">
      <div style="font-size:14px;line-height:1.6;color:#1e293b;border-top:1px solid #e2e8f0;padding-top:16px">
        <p style="margin:0 0 10px;font-size:14px;color:#64748b">Warm Regards,</p>
        <div style="font-size:15px;font-weight:700;color:#0f172a;margin-bottom:6px">
          Balaji Enterprises - 9022015965
        </div>
        <div style="font-size:13px;color:#334155;line-height:1.8;margin-bottom:4px">
          <strong>e.</strong> <a href="mailto:sales.nag2020@gmail.com" style="color:#1d4ed8;text-decoration:none">sales.nag2020@gmail.com</a>
          &nbsp;&nbsp;&nbsp;
          <strong>w.</strong> <a href="http://www.Balajiservices.co.in" target="_blank" style="color:#1d4ed8;text-decoration:none">www.Balajiservices.co.in</a>
        </div>
        <div style="font-size:13px;color:#475569;line-height:1.6">
          <strong>a.</strong> Plot No-U-1, Electronic Zone Square, Beside TCI Fright Godown, MIDC Hingna Nagpur - 440016
        </div>
      </div>
    </td>
  </tr>

  <!-- FOOTER -->
  <tr>
    <td style="background:#f1f5f9;padding:10px 22px;text-align:center;border-top:1px solid #e2e8f0">
      <p style="margin:0;font-size:11px;color:#94a3b8">
        Balaji Enterprises &bull; Plot No-U-1, Electronic Zone Square, MIDC Hingna, Nagpur
      </p>
    </td>
  </tr>

</table>
</td></tr>
</table>
</body>
</html>`;

  const textBody = [
    `Dear ${buyerName},`,
    ``,
    `Thank you for your enquiry. Please find below the details for: ${prod.name}`,
    ``,
    `PRODUCT DETAILS`,
    `  Name  : ${prod.name}`,
    prod.group ? `  Group : ${prod.group}` : null,
    `  Price : ${prod.price} ${prod.unit || 'per unit'}`,
    prod.specs ? `  Specs : ${prod.specs}` : null,
    prod.description ? `  Info  : ${prod.description}` : null,
    prod.pdfUrl ? `  PDF Brochure: Attached to this email (${prod.pdfUrl})` : null,
    ``,
    `Warm Regards,`,
    `Balaji Enterprises - 9022015965`,
    `e. sales.nag2020@gmail.com   w. www.Balajiservices.co.in`,
    `a. Plot No-U-1, Electronic Zone Square, Beside TCI Fright Godown, MIDC Hingna Nagpur - 440016`
  ].filter(l => l !== null).join('\n');

  // ── Primary Delivery: Google Apps Script HTTPS Webhook (Port 443 — 100% reliable on Render) ──
  if (GOOGLE_SCRIPT_WEBHOOK_URL) {
    try {
      console.log(`${c.cyan}🚀 Sending email via Google Apps Script HTTPS Webhook...${c.reset}`);
      const imagesForWebhook = (attachmentsForProd || []).filter(a => a.cid).map(a => ({
        cid: a.cid,
        base64: a.content ? Buffer.from(a.content).toString('base64') : '',
        contentType: a.contentType || 'image/jpeg',
        filename: a.filename || 'product.jpg'
      }));

      const allAttachmentsForWebhook = (attachmentsForProd || []).map(a => ({
        cid: a.cid || '',
        base64: a.content ? Buffer.from(a.content).toString('base64') : '',
        contentType: a.contentType || (a.filename?.endsWith('.pdf') ? 'application/pdf' : 'image/jpeg'),
        filename: a.filename || 'attachment'
      }));

      const res = await fetch(GOOGLE_SCRIPT_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: toEmail,
          subject: `${prod.name} — Balaji Enterprises`,
          text: textBody,
          html: htmlBody,
          fromName: SMTP_FROM_NAME,
          images: imagesForWebhook,
          attachments: allAttachmentsForWebhook
        })
      });

      const resText = await res.text();
      let resJson = {};
      try { resJson = JSON.parse(resText); } catch (_) { }

      if (res.ok && resJson.success) {
        console.log(`${c.green}✅ Product email sent via Google Apps Script: "${prod.name}" → ${toEmail}${c.reset}`);
        return;
      } else {
        console.log(`${c.yellow}⚠️ Webhook response: ${resText.slice(0, 150)}. Falling back to SMTP...${c.reset}`);
      }
    } catch (whErr) {
      console.log(`${c.yellow}⚠️ Webhook delivery failed (${whErr.message}). Falling back to SMTP...${c.reset}`);
    }
  }

  // ── Fallback Delivery: Direct SMTP (for local dev / environments with unblocked SMTP ports) ──
  const mailOptions = {
    from: `"${SMTP_FROM_NAME}" <${SELLER_EMAIL}>`,
    to: toEmail,
    subject: `${prod.name} — Balaji Enterprises`,
    html: htmlBody,
    text: textBody,
    attachments: attachmentsForProd
  };

  try {
    await transporter.sendMail(mailOptions);
    console.log(`${c.green}✅ Product email sent via SMTP: "${prod.name}" → ${toEmail}${c.reset}`);
  } catch (primaryErr) {
    console.log(`${c.yellow}⚠️ Primary SMTP failed (${primaryErr.message}). Retrying via fallback...${c.reset}`);
    if (fallbackTransporter) {
      try {
        await fallbackTransporter.sendMail(mailOptions);
        console.log(`${c.green}✅ Product email sent via fallback: "${prod.name}" → ${toEmail}${c.reset}`);
      } catch (fallbackErr) {
        throw new Error(`Primary failed: ${primaryErr.message} | Fallback failed: ${fallbackErr.message}`);
      }
    } else {
      throw primaryErr;
    }
  }
}

// ----------------------------------------------------------------------
// 📨 Outbound SMTP Transporter (Pure IPv4 SSL Port 465)
// ----------------------------------------------------------------------
async function getSmtpTransporters() {
  const cleanPassword = SELLER_APP_PASSWORD.replace(/\s+/g, '');
  const targetHost = (SMTP_HOST || 'smtp.gmail.com').trim();
  const targetPort = SMTP_PORT || 465;

  let ipv4Addresses = [];
  try {
    const res = await dns.promises.lookup(targetHost, { all: true, family: 4 });
    ipv4Addresses = (res || []).map(r => r.address).filter(Boolean);
  } catch (err) {
    console.log(`${c.yellow}⚠️ DNS IPv4 lookup failed (${err.message}). Using hostname direct.${c.reset}`);
  }

  // Passing resolved IPv4 addresses directly forces Nodemailer to bypass its internal
  // random DNS resolver which picks IPv6 and crashes with ENETUNREACH on cloud hosts like Render.
  const primaryHost = ipv4Addresses[0] || targetHost;
  const fallbackHost = ipv4Addresses[1] || ipv4Addresses[0] || targetHost;

  const primary = nodemailer.createTransport({
    host: primaryHost,
    port: targetPort,
    secure: targetPort === 465,
    tls: {
      servername: targetHost,
      rejectUnauthorized: false
    },
    auth: { user: SELLER_EMAIL, pass: cleanPassword },
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 35000
  });

  // Fallback: Port 587 STARTTLS (open and unrestricted on Koyeb)
  const fallback = nodemailer.createTransport({
    host: fallbackHost,
    port: 587,
    secure: false,
    tls: {
      servername: targetHost,
      rejectUnauthorized: false
    },
    auth: { user: SELLER_EMAIL, pass: cleanPassword },
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 35000
  });

  return { primary, fallback, primaryHost };
}

// Synchronous in-memory lock to guarantee we never send duplicate replies to the same person
const sentReplyLocks = new Set();

// ----------------------------------------------------------------------
// 📨 Auto Email Reply — strictly ONE reply per enquiry & never twice to same person
// ----------------------------------------------------------------------
async function sendAutoReplyEmail(toEmail, lead, originalSubject) {
  if (!SELLER_EMAIL || !SELLER_APP_PASSWORD) {
    console.log(`${c.yellow}⚠️  Auto-reply skipped: SELLER_EMAIL / SELLER_APP_PASSWORD not configured in .env${c.reset}`);
    return;
  }

  const cleanTo = (String(toEmail).match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] || String(toEmail)).toLowerCase().trim();

  const buyerName = lead.buyer?.name || 'Valued Customer';
  const enquiredList = lead.enquiredProductsList || [];

  if (enquiredList.length === 0) {
    console.log(`${c.yellow}⚠️  No enquired products list found under "Products enquired by the buyer". No emails sent.${c.reset}`);
    return;
  }

  // ── Match buyer's enquired products against seller's catalog ──
  console.log(`${c.cyan}🔍 Matching ${enquiredList.length} enquired product(s) against catalog...${c.reset}`);
  const matches = await matchEnquiredProductsToCatalog(enquiredList, lead.product?.name);

  if (matches.length === 0) {
    console.log(`${c.yellow}⚠️  None of the ${enquiredList.length} enquired products matched the catalog. No emails sent.${c.reset}`);
    return;
  }

  // Strictly send ONLY ONE reply per enquiry (the best matching catalog product)
  const { catalogProduct: prod, enquiredItem } = matches[0];
  const lockKey = `${cleanTo}|${(prod.name || '').toLowerCase().trim()}`;
  const uidKey = lead.emailUid ? `${cleanTo}|uid:${lead.emailUid}` : null;

  // Check in-memory lock
  if (sentReplyLocks.has(lockKey) || (uidKey && sentReplyLocks.has(uidKey))) {
    console.log(`${c.yellow}⏭️  Auto-reply already sent to ${cleanTo} for "${prod.name}". Skipping duplicate reply.${c.reset}`);
    return;
  }

  // Check persisted sent_replies_cache.json
  if (fs.existsSync(SENT_REPLIES_FILE)) {
    try {
      const prevReplies = JSON.parse(fs.readFileSync(SENT_REPLIES_FILE, 'utf8') || '[]');
      const alreadySent = prevReplies.some(r => {
        const rTo = (String(r.to || '').match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] || String(r.to || '')).toLowerCase().trim();
        const samePerson = rTo === cleanTo;
        const sameProduct = (r.productName || '').toLowerCase().trim() === (prod.name || '').toLowerCase().trim();
        const sameUid = lead.emailUid && r.emailUid && String(r.emailUid) === String(lead.emailUid);
        return samePerson && (sameProduct || sameUid);
      });
      if (alreadySent) {
        sentReplyLocks.add(lockKey);
        if (uidKey) sentReplyLocks.add(uidKey);
        console.log(`${c.yellow}⏭️  Auto-reply already sent previously to ${cleanTo} for "${prod.name}". Skipping duplicate reply.${c.reset}`);
        return;
      }
    } catch (_) { }
  }

  // Lock synchronously BEFORE sending so concurrent runs can never double-send
  sentReplyLocks.add(lockKey);
  if (uidKey) sentReplyLocks.add(uidKey);

  const { primary: transporter, fallback: fallbackTransporter, primaryHost } = await getSmtpTransporters();
  console.log(`${c.cyan}🔌 Outbound SMTP configured via pure IPv4 (${primaryHost}:${SMTP_PORT || 465})...${c.reset}`);
  console.log(`${c.green}📬 Sending 1 product reply email to ${toEmail} for "${prod.name}"...${c.reset}`);

  let sentCount = 0;
  let totalImages = 0;

  for (const { catalogProduct: prod, enquiredItem } of [matches[0]]) {
    // Collect all unique image URLs for this product (primary + extraImageUrls)
    const extraUrls = Array.isArray(prod.extraImageUrls)
      ? prod.extraImageUrls.map(u => String(u || '').trim()).filter(u => u.startsWith('http'))
      : (typeof prod.extraImageUrls === 'string'
        ? prod.extraImageUrls.split(/[,\n]+/).map(s => s.trim()).filter(u => u.startsWith('http'))
        : []);
    const rawUrls = [...(prod.imageUrl ? [String(prod.imageUrl).trim()] : []), ...extraUrls].filter(u => u.startsWith('http'));
    const allUrls = [...new Set(rawUrls)];

    const prodKey = prod.id || prod.name || 'prod';
    const safeProdId = String(prodKey).replace(/[^a-zA-Z0-9]/g, '').slice(0, 16) || 'prod';
    const attachmentsForProd = [];
    const cidMapForProd = {};
    const imgSourcesForHtml = [];
    let attachedImgCount = 0;

    for (let i = 0; i < allUrls.length; i++) {
      const imgData = await downloadImageBuffer(allUrls[i]);
      if (!imgData) {
        console.log(`${c.yellow}⚠️ Could not download image ${i + 1}/${allUrls.length} (${allUrls[i]}), using direct URL fallback.${c.reset}`);
        imgSourcesForHtml.push(allUrls[i]);
        continue;
      }
      const ext = imgData.contentType.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
      // Alphanumeric-only CID works reliably in both Nodemailer SMTP and Google Apps Script GmailApp
      const cid = `prod_${safeProdId}_img${i}`;
      attachmentsForProd.push({
        filename: `${(prod.name || 'product').replace(/[^a-z0-9]/gi, '_')}_${i + 1}.${ext}`,
        content: imgData.buffer,
        contentType: imgData.contentType,
        cid
      });
      imgSourcesForHtml.push(`cid:${cid}`);
      attachedImgCount++;
    }
    if (imgSourcesForHtml.length > 0) {
      cidMapForProd[prodKey] = imgSourcesForHtml;
      if (prod.id) cidMapForProd[prod.id] = imgSourcesForHtml;
      console.log(`${c.green}🖼️  ${imgSourcesForHtml.length} image(s) ready for "${prod.name}" (${attachedImgCount} embedded as CID)${c.reset}`);
    }

    // PDF Brochure / Catalogue Attachment
    let hasPdfAttached = false;
    if (prod.pdfUrl) {
      console.log(`${c.cyan}📄 Downloading PDF catalogue for "${prod.name}"...${c.reset}`);
      const pdfData = await downloadPdfBuffer(prod.pdfUrl);
      if (pdfData && pdfData.buffer && pdfData.buffer.length > 0) {
        const cleanName = (prod.name || 'Product').replace(/[^a-z0-9]/gi, '_');
        const pdfFilename = `${cleanName}_Catalogue.pdf`;
        attachmentsForProd.push({
          filename: pdfFilename,
          content: pdfData.buffer,
          contentType: 'application/pdf'
        });
        hasPdfAttached = true;
        console.log(`${c.green}📎 Attached PDF catalogue: ${pdfFilename} (${(pdfData.buffer.length / 1024).toFixed(1)} KB)${c.reset}`);
      } else {
        console.log(`${c.yellow}⚠️ Could not download PDF catalogue from: ${prod.pdfUrl}${c.reset}`);
      }
    }

    try {
      await sendProductReplyEmail(transporter, toEmail, buyerName, prod, cidMapForProd, attachmentsForProd, fallbackTransporter);
      sentCount++;
      totalImages += attachmentsForProd.length;

      saveSentReplyToCache({
        sentAt: new Date().toISOString(),
        to: toEmail,
        emailUid: lead.emailUid || null,
        subject: `${prod.name} — Balaji Enterprises`,
        buyerName,
        productName: prod.name,
        matchedProductName: prod.name,
        enquiredItem,
        imageCount: imgSourcesForHtml.length,
        hasPdf: hasPdfAttached
      });
    } catch (err) {
      console.log(`${c.yellow}⚠️  Failed to send email for "${prod.name}": ${err.message}${c.reset}`);
    }

    // Delay between individual emails to prevent SMTP throttling
    if (matches.length > 1) await new Promise(r => setTimeout(r, 1200));
  }

  console.log(`${c.green}${c.bold}📧 Done: ${sentCount}/${matches.length} separate product emails sent to ${toEmail}${totalImages > 0 ? ` (${totalImages} image${totalImages > 1 ? 's' : ''} total)` : ''}.${c.reset}`);
}

// ----------------------------------------------------------------------
// 🔄 Live IMAP Inbox Polling Loop
// ----------------------------------------------------------------------
let activePollPromise = null;
let pollStartTime = 0;

async function pollInbox() {
  if (activePollPromise) {
    // Self-healing watchdog only if genuinely stuck > 120s
    if (Date.now() - pollStartTime > 120000) {
      console.log(`[${getTs()}] ⚠️ Previous poll cycle stuck (>120s). Resetting lock.`);
      activePollPromise = null;
    } else {
      return activePollPromise;
    }
  }

  pollStartTime = Date.now();
  activePollPromise = _runPollInbox().finally(() => {
    activePollPromise = null;
  });
  return activePollPromise;
}

async function _runPollInbox() {
  if (!SELLER_EMAIL || !SELLER_APP_PASSWORD) {
    console.log(`[${getTs()}] ⏳ [LISTENING] Active in terminal. Looking for emails from: ${c.green}${TARGET_SENDER}${c.reset}`);
    console.log(`           ↳ Set SELLER_EMAIL & SELLER_APP_PASSWORD in .env for live IMAP connection.`);
    return;
  }

  const cleanPassword = SELLER_APP_PASSWORD.replace(/\s+/g, '');
  const imapConfig = {
    imap: {
      user: SELLER_EMAIL,
      password: cleanPassword,
      host: IMAP_HOST,
      port: IMAP_PORT,
      tls: true,
      tlsOptions: { rejectUnauthorized: false },
      connTimeout: 15000,
      authTimeout: 15000,
      socketTimeout: 20000,
      keepalive: false
    }
  };

  let connection = null;
  try {
    console.log(`[${getTs()}] 🔌 Checking Gmail (${c.cyan}${SELLER_EMAIL}${c.reset})...`);
    connection = await withTimeout(imaps.connect(imapConfig), 25000, 'IMAP connection timed out (25s)');

    if (connection && connection.imap) {
      connection.imap.on('error', (err) => {
        console.warn(`[${getTs()}] ⚠️ IMAP socket warning: ${err.message}`);
      });
    }

    await withTimeout(connection.openBox('INBOX'), 15000, 'IMAP openBox timed out (15s)');
    console.log(`[${getTs()}] 🟢 ${c.bold}${c.green}AUTHENTICATED & CONNECTED TO GMAIL!${c.reset}`);
    // Calculate 24 hours ago date for IMAP SINCE filter
    const last24Hours = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const sinceDateStr = `${last24Hours.getDate()}-${months[last24Hours.getMonth()]}-${last24Hours.getFullYear()}`;

    console.log(`[${getTs()}] 🔍 Scanning inbox for emails in the last 24 hours (since ${sinceDateStr}) from: ${c.bold}${c.cyan}${ALLOWED_SENDERS.join(', ')}${c.reset}...`);

    const fetchOptions = {
      bodies: ['HEADER', 'TEXT', ''],
      markSeen: false
    };

    let allMessages = [];
    // Fetch emails whose subject starts with / contains "Enquiry" OR emails from 25128067@pvgcoet.ac.in (for localhost testing)
    const imapSearchQueries = [
      { label: 'Subject: Enquiry', criteria: [['SINCE', sinceDateStr], ['HEADER', 'SUBJECT', 'Enquiry']] },
      { label: '25128067@pvgcoet.ac.in', criteria: [['SINCE', sinceDateStr], ['HEADER', 'FROM', '25128067@pvgcoet.ac.in']] }
    ];

    for (const q of imapSearchQueries) {
      try {
        const msgs = await withTimeout(
          connection.search(q.criteria, fetchOptions),
          30000,
          `Search for ${q.label} timed out (30s)`
        );
        allMessages = allMessages.concat(msgs);
      } catch (err) {
        console.warn(`Search for ${q.label} notice:`, err.message);
      }
    }

    // Deduplicate messages by UID
    const seenMap = new Map();
    for (const item of allMessages) {
      const uid = item.attributes?.uid;
      if (uid && !seenMap.has(uid)) {
        seenMap.set(uid, item);
      } else if (!uid) {
        seenMap.set(Math.random(), item);
      }
    }
    const messages = Array.from(seenMap.values());

    if (fs.existsSync(PROCESSED_UIDS_FILE)) {
      try {
        processedUids = new Set(JSON.parse(fs.readFileSync(PROCESSED_UIDS_FILE, 'utf8') || '[]'));
      } catch (_) { }
    }

    if (messages.length === 0) {
      console.log(`[${getTs()}] 📭 0 emails found in the last 24 hours from ${c.green}${ALLOWED_SENDERS.join(', ')}${c.reset}. (Listening live every ${POLL_INTERVAL_SECONDS}s)`);
    } else {
      // Filter out messages that haven't been processed yet, strictly ensuring date is within last 24 hours
      const last24HoursMs = last24Hours.getTime();
      const unprocessedMessages = messages.filter(item => {
        const uid = item.attributes?.uid;
        if (processedUids.has(uid)) return false;
        // Verify internal date or attributes date if available
        if (item.attributes?.date) {
          const itemDate = new Date(item.attributes.date).getTime();
          if (itemDate < last24HoursMs) return false;
        }
        return true;
      });

      // Sort by UID / date ascending so the newest emails are at the end
      unprocessedMessages.sort((a, b) => {
        const uidA = a.attributes?.uid || 0;
        const uidB = b.attributes?.uid || 0;
        return uidA - uidB;
      });
      const newMessages = unprocessedMessages;

      if (newMessages.length === 0) {
        console.log(`[${getTs()}] 📭 All ${messages.length} email(s) in the last 24 hours from ${c.green}${TARGET_SENDER}${c.reset} are already processed and up to date.`);
      } else {
        console.log(`[${getTs()}] ${c.magenta}${c.bold}📬 Found ${newMessages.length} email(s) in the last 24 hours from ${TARGET_SENDER}! Processing into CRM:${c.reset}`);

        for (let i = 0; i < newMessages.length; i++) {
          const item = newMessages[i];
          const uid = item.attributes?.uid;
          if (uid) {
            processedUids.add(uid);
            try {
              fs.writeFileSync(PROCESSED_UIDS_FILE, JSON.stringify([...processedUids], null, 2));
            } catch (_) { }
          }

          const allParts = item.parts.find(p => p.which === '');
          const rawContent = allParts ? allParts.body : '';
          const parsed = await simpleParser(rawContent);

          const fromAddress = parsed.from?.text || parsed.from?.value?.[0]?.address || TARGET_SENDER;
          const subject = parsed.subject || '(No Subject)';
          const body = extractFullEmailBody(parsed, rawContent);
          const date = parsed.date || new Date();

          if (parsed.date && new Date(parsed.date).getTime() < last24HoursMs) {
            console.log(`[${getTs()}] ⏭️  SKIPPED: Email (UID: ${uid || 'N/A'}) is older than 24 hours (${new Date(parsed.date).toLocaleString()}).`);
            continue;
          }

          console.log(`\n[${getTs()}] Displaying email [${i + 1}/${newMessages.length}] (UID: ${uid || 'N/A'}) in terminal...`);
          await displayAndProcessEmail(body, fromAddress, subject, date, uid);
        }
      }
    }

    // ── Recent 10 Inbox Emails from ANY sender (for Settings Monitor only; does NOT create enquiries) ──
    try {
      const headerOnlyOptions = {
        bodies: ['HEADER.FIELDS (FROM SUBJECT DATE)'],
        markSeen: false
      };
      const allInboxMsgs = await withTimeout(
        connection.search([['SINCE', sinceDateStr]], headerOnlyOptions),
        20000,
        'Recent inbox headers scan timed out (20s)'
      );
      if (Array.isArray(allInboxMsgs) && allInboxMsgs.length > 0) {
        allInboxMsgs.sort((a, b) => (b.attributes?.uid || 0) - (a.attributes?.uid || 0));
        const latestTen = allInboxMsgs.slice(0, 10);

        // Load existing recent cache so we don't re-download bodies we already have
        let existingBodiesByUid = new Map();
        if (fs.existsSync(RECENT_EMAILS_FILE)) {
          try {
            const cachedList = JSON.parse(fs.readFileSync(RECENT_EMAILS_FILE, 'utf8') || '[]');
            if (Array.isArray(cachedList)) {
              for (const cItem of cachedList) {
                if (cItem.uid && typeof cItem.body === 'string' && cItem.body.length > 0) {
                  existingBodiesByUid.set(cItem.uid, cItem.body);
                }
              }
            }
          } catch (_) { }
        }

        // Fetch full body ONLY for the top 10 UIDs that don't have a cached body yet
        const missingUids = latestTen
          .map(m => m.attributes?.uid)
          .filter(uid => uid && !existingBodiesByUid.has(uid));

        const fetchedBodiesByUid = new Map();
        if (missingUids.length > 0) {
          try {
            const fullMsgs = await withTimeout(
              connection.search([['UID', missingUids.join(',')]], { bodies: [''], markSeen: false }),
              25000,
              'Recent 10 email bodies fetch timed out (25s)'
            );
            for (const fm of (fullMsgs || [])) {
              const fUid = fm.attributes?.uid;
              const rawPart = fm.parts?.find(p => p.which === '');
              if (fUid && rawPart?.body) {
                const parsedFull = await simpleParser(rawPart.body);
                const cleanBody = extractFullEmailBody(parsedFull, '');
                fetchedBodiesByUid.set(fUid, cleanBody);
              }
            }
          } catch (bodyErr) {
            console.warn(`[${getTs()}] Recent email bodies fetch notice:`, bodyErr.message);
          }
        }

        const recentEntries = [];
        for (const item of latestTen) {
          const uid = item.attributes?.uid || null;
          const hdrPart = item.parts?.find(p => p.which && p.which.toUpperCase().startsWith('HEADER'));
          let fromVal = 'Unknown Sender';
          let subjectVal = '(No Subject)';
          let dateVal = item.attributes?.date || new Date().toISOString();

          if (hdrPart && hdrPart.body) {
            if (typeof hdrPart.body === 'string') {
              const parsedHdr = await simpleParser(hdrPart.body);
              fromVal = parsedHdr.from?.text || fromVal;
              subjectVal = parsedHdr.subject || subjectVal;
              dateVal = parsedHdr.date ? parsedHdr.date.toISOString() : dateVal;
            } else {
              const hdrObj = hdrPart.body;
              fromVal = Array.isArray(hdrObj.from) ? hdrObj.from[0] : (hdrObj.from || fromVal);
              subjectVal = Array.isArray(hdrObj.subject) ? hdrObj.subject[0] : (hdrObj.subject || subjectVal);
              dateVal = Array.isArray(hdrObj.date) ? hdrObj.date[0] : (hdrObj.date || dateVal);
            }
          }
          const cleanSubj = String(subjectVal).trim();
          const isIndiaMart = /^(?:fwd:\s*|re:\s*)*enquiry\b/i.test(cleanSubj);
          const fullBody = (uid && (fetchedBodiesByUid.get(uid) ?? existingBodiesByUid.get(uid))) || '';
          recentEntries.push({
            uid,
            from: String(fromVal).trim(),
            subject: String(subjectVal).trim(),
            date: new Date(dateVal).toISOString(),
            isIndiaMart,
            body: fullBody
          });
        }
        updateRecentEmailsCache(recentEntries);
      }
    } catch (recentErr) {
      console.warn(`[${getTs()}] Recent 10 emails scan notice:`, recentErr.message);
    }
  } catch (error) {
    console.log(`[${getTs()}] ${c.red}❌ IMAP Notice: ${error.message}${c.reset}`);
    if (error.message.includes('simultaneous connections')) {
      console.log(`[${getTs()}] ${c.yellow}⏳ Cooldown: Waiting for Gmail to release socket...${c.reset}`);
      await new Promise(r => setTimeout(r, 15000));
    }
  } finally {
    if (connection) {
      try {
        connection.end();
      } catch (_) { }
      try {
        if (connection.imap && typeof connection.imap.destroy === 'function') {
          connection.imap.destroy();
        }
      } catch (_) { }
    }
  }
}

// ----------------------------------------------------------------------
// 🌐 Built-in Local HTTP API Server for Website Integration (Port 5001)
// ----------------------------------------------------------------------
const apiServer = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.url === '/' || req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'online',
      service: 'Balaji CRM Email Engine',
      autoReplyEnabled: AUTO_REPLY_ENABLED,
      timestamp: new Date().toISOString()
    }));
    return;
  }

  // ── GET / POST /api/auto-reply-status — live Start/Stop Auto-Reply toggle ──
  if (req.url === '/api/auto-reply-status' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, enabled: AUTO_REPLY_ENABLED }));
    return;
  }

  if (req.url === '/api/auto-reply-status' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        if (typeof payload.enabled === 'boolean') {
          AUTO_REPLY_ENABLED = payload.enabled;
          fs.writeFileSync(AUTO_REPLY_STATE_FILE, JSON.stringify({ enabled: AUTO_REPLY_ENABLED, updatedAt: new Date().toISOString() }, null, 2));
          console.log(`${c.cyan}🔄 Auto-Reply Engine ${AUTO_REPLY_ENABLED ? `${c.green}STARTED (ENABLED)` : `${c.red}STOPPED (DISABLED)`}${c.reset}`);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, enabled: AUTO_REPLY_ENABLED }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  if (req.url === '/api/leads') {
    let leads = [];
    if (fs.existsSync(LEADS_FILE)) {
      try {
        leads = JSON.parse(fs.readFileSync(LEADS_FILE, 'utf8') || '[]');
        leads = leads.filter(l => !isLeadDeleted(l) && !(l.product?.name === 'General Industrial Product' && l.buyer?.name === 'IndiaMART Buyer'));
      } catch (_) { }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, count: leads.length, leads }));
    return;
  }

  // ── GET /api/recent-emails — last 10 inbox emails from ANY sender (rolling window) ──
  if (req.url === '/api/recent-emails' && req.method === 'GET') {
    let emails = [];
    if (fs.existsSync(RECENT_EMAILS_FILE)) {
      try {
        emails = JSON.parse(fs.readFileSync(RECENT_EMAILS_FILE, 'utf8') || '[]');
        if (!Array.isArray(emails)) emails = [];
      } catch (_) { }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, count: emails.length, emails: emails.slice(0, 10) }));
    return;
  }

  if (req.url === '/api/fetch-now' || req.url === '/api/sync') {
    pollInbox().then(() => {
      let leads = [];
      if (fs.existsSync(LEADS_FILE)) {
        try {
          leads = JSON.parse(fs.readFileSync(LEADS_FILE, 'utf8') || '[]');
          leads = leads.filter(l => !isLeadDeleted(l) && !(l.product?.name === 'General Industrial Product' && l.buyer?.name === 'IndiaMART Buyer'));
        } catch (_) { }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, message: 'Inbox checked successfully', leads }));
    }).catch(err => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    });
    return;
  }

  // ── POST /api/delete-lead — delete a single lead from cache ──
  if (req.url === '/api/delete-lead' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        let leads = [];
        if (fs.existsSync(LEADS_FILE)) {
          leads = JSON.parse(fs.readFileSync(LEADS_FILE, 'utf8') || '[]');
        }

        // Record identifiers in persistent deleted set
        if (payload.query_id) recordDeletedLead(payload.query_id);
        if (payload.id) recordDeletedLead(payload.id);
        if (payload.emailUid) {
          recordDeletedLead(payload.emailUid);
          processedUids.add(Number(payload.emailUid));
          try {
            fs.writeFileSync(PROCESSED_UIDS_FILE, JSON.stringify([...processedUids], null, 2));
          } catch (_) { }
        }

        leads = leads.filter(l => {
          if (payload.query_id && (l.query_id === payload.query_id || l.id === payload.query_id)) {
            if (l.emailUid) processedUids.add(Number(l.emailUid));
            return false;
          }
          if (payload.id && (l.id === payload.id || l.query_id === payload.id)) {
            if (l.emailUid) processedUids.add(Number(l.emailUid));
            return false;
          }
          if (payload.emailUid && l.emailUid == payload.emailUid) {
            processedUids.add(Number(l.emailUid));
            return false;
          }
          if (payload.phone && payload.productName &&
            l.buyer?.phone === payload.phone && l.product?.name === payload.productName) {
            if (l.emailUid) processedUids.add(Number(l.emailUid));
            if (l.query_id) recordDeletedLead(l.query_id);
            return false;
          }
          return true;
        });

        fs.writeFileSync(LEADS_FILE, JSON.stringify(leads, null, 2));
        try {
          fs.writeFileSync(PROCESSED_UIDS_FILE, JSON.stringify([...processedUids], null, 2));
        } catch (_) { }

        console.log(`🗑️ Deleted lead (${payload.query_id || payload.id || 'N/A'}) from local cache.`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: leads.length }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  if (req.url === '/api/clear-leads' && req.method === 'POST') {
    try {
      let leads = [];
      if (fs.existsSync(LEADS_FILE)) {
        try {
          leads = JSON.parse(fs.readFileSync(LEADS_FILE, 'utf8') || '[]');
        } catch (_) { }
      }
      for (const l of leads) {
        if (l.query_id) recordDeletedLead(l.query_id);
        if (l.id) recordDeletedLead(l.id);
        if (l.emailUid) {
          recordDeletedLead(l.emailUid);
          processedUids.add(Number(l.emailUid));
        }
      }
      fs.writeFileSync(LEADS_FILE, JSON.stringify([], null, 2));
      try {
        fs.writeFileSync(PROCESSED_UIDS_FILE, JSON.stringify([...processedUids], null, 2));
      } catch (_) { }
      console.log(`🧹 All product requests cleared and marked as processed.`);
    } catch (_) { }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, message: 'All leads cleared' }));
    return;
  }

  // ── GET /api/products — serve cached product catalog ──
  if (req.url === '/api/products' && req.method === 'GET') {
    let products = [];
    if (fs.existsSync(PRODUCTS_FILE)) {
      try { products = JSON.parse(fs.readFileSync(PRODUCTS_FILE, 'utf8') || '[]'); } catch (_) { }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, count: products.length, products }));
    return;
  }

  // ── POST /api/sync-products — frontend pushes latest product catalog (with imageUrls) ──
  if (req.url === '/api/sync-products' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const products = Array.isArray(payload.products) ? payload.products : [];
        fs.writeFileSync(PRODUCTS_FILE, JSON.stringify(products, null, 2));
        console.log(`📦 ${c.cyan}Product catalog synced: ${products.length} product(s) cached locally for email auto-reply.${c.reset}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: products.length }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // ── GET /api/sent-replies — return log of all auto-reply emails sent ──
  if (req.url === '/api/sent-replies' && req.method === 'GET') {
    let replies = [];
    if (fs.existsSync(SENT_REPLIES_FILE)) {
      try { replies = JSON.parse(fs.readFileSync(SENT_REPLIES_FILE, 'utf8') || '[]'); } catch (_) { }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, count: replies.length, replies }));
    return;
  }

  // ── POST /api/sync-sent-replies — frontend seeds backend cache from Firestore on boot/load ──
  if (req.url === '/api/sync-sent-replies' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        const incoming = Array.isArray(payload.replies) ? payload.replies : [];
        let existing = [];
        if (fs.existsSync(SENT_REPLIES_FILE)) {
          try { existing = JSON.parse(fs.readFileSync(SENT_REPLIES_FILE, 'utf8') || '[]'); } catch (_) { }
        }
        const mergedMap = new Map();
        for (const r of [...existing, ...incoming]) {
          const cleanTo = (String(r.to || '').match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0] || String(r.to || '')).toLowerCase().trim();
          const prodNorm = (r.productName || '').toLowerCase().trim();
          const key = `${r.sentAt || ''}|${cleanTo}|${prodNorm}`;
          if (!mergedMap.has(key)) {
            mergedMap.set(key, r);
          }
          if (cleanTo && prodNorm) {
            sentReplyLocks.add(`${cleanTo}|${prodNorm}`);
          }
          if (cleanTo && r.emailUid) {
            sentReplyLocks.add(`${cleanTo}|uid:${r.emailUid}`);
          }
        }
        const merged = Array.from(mergedMap.values())
          .sort((a, b) => new Date(b.sentAt || 0).getTime() - new Date(a.sentAt || 0).getTime())
          .slice(0, 200);
        fs.writeFileSync(SENT_REPLIES_FILE, JSON.stringify(merged, null, 2));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: merged.length }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // ── POST /api/clear-sent-replies — clear all sent replies log ──
  if (req.url === '/api/clear-sent-replies' && req.method === 'POST') {
    try {
      fs.writeFileSync(SENT_REPLIES_FILE, JSON.stringify([], null, 2));
      console.log(`🧹 ${c.cyan}All sent replies cleared from cache.${c.reset}`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, message: 'All sent replies cleared' }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // ── POST /api/delete-sent-reply — delete single sent reply ──
  if (req.url === '/api/delete-sent-reply' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', () => {
      try {
        const payload = JSON.parse(body || '{}');
        let replies = [];
        if (fs.existsSync(SENT_REPLIES_FILE)) {
          replies = JSON.parse(fs.readFileSync(SENT_REPLIES_FILE, 'utf8') || '[]');
        }
        if (payload.sentAt) {
          replies = replies.filter(r => r.sentAt !== payload.sentAt);
        } else if (typeof payload.index === 'number') {
          replies.splice(payload.index, 1);
        }
        fs.writeFileSync(SENT_REPLIES_FILE, JSON.stringify(replies, null, 2));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count: replies.length }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Endpoint not found' }));
});

const API_PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 5001;
apiServer.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`ℹ️ Ingestion API port ${API_PORT} is already active and serving.`);
  } else {
    console.error('API server error:', err.message);
  }
});

apiServer.listen(API_PORT, '0.0.0.0', () => {
  console.log(`🌐 ${c.green}Live Ingestion API Server online (Port: ${API_PORT}) | Engine Ready${c.reset}`);
});

// ----------------------------------------------------------------------
// 🔄 Strictly Sequential Polling Loop (Zero Overlapping Connections)
// ----------------------------------------------------------------------
async function startSequentialPolling() {
  while (true) {
    try {
      await pollInbox();
    } catch (err) {
      console.log(`[${getTs()}] ⚠️ Polling cycle error caught: ${err.message}`);
    } finally {
      isPolling = false;
    }
    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_SECONDS * 1000));
  }
}

startSequentialPolling();

// ----------------------------------------------------------------------
// 💓 Cloud Keep-Alive: Ping public endpoint every 10 minutes to prevent
// Render free tier web service from sleeping due to inactivity
// ----------------------------------------------------------------------
const cloudKeepAliveUrl = process.env.RENDER_EXTERNAL_URL ||
  (process.env.VITE_BACKEND_API_URL && process.env.VITE_BACKEND_API_URL.startsWith('http') ? process.env.VITE_BACKEND_API_URL : null);

if (cloudKeepAliveUrl) {
  const pingUrl = `${cloudKeepAliveUrl.replace(/\/+$/, '')}/health`;
  setInterval(() => {
    try {
      const client = pingUrl.startsWith('https') ? https : http;
      client.get(pingUrl, (res) => {
        res.resume();
      }).on('error', () => { });
    } catch (_) { }
  }, 10 * 60 * 1000);
}

// Interactive terminal trigger: only if running in an interactive TTY
if (process.stdin.isTTY) {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', async (data) => {
    const input = data.trim().toLowerCase();
    if (input === '' || input === 'check' || input === 'sync') {
      console.log(`\n[${getTs()}] 🔄 Checking for new emails from ${ALLOWED_SENDERS.join(', ')}...`);
      await pollInbox();
    }
  });
}

