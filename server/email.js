// server/email.js
// Central email sender. Every request-lifecycle email automatically
// CC's the manager address in MANAGER_CC_EMAIL (Lynsey), from the
// moment a request is received through to completion, without any
// caller having to remember to add it.
const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');

const { OUTBOX_DIR, getRequest } = require('./db'); // lives under the permanent data folder

const FROM_NAME = process.env.EMAIL_FROM_NAME || 'WSE Container Team';
const FROM_ADDRESS = process.env.EMAIL_FROM || 'onboarding@resend.dev';
const MANAGER_CC_EMAIL = (process.env.MANAGER_CC_EMAIL || '').trim();
// Lynsey is copied ONLY on giveaway / merchandise requests (stock out, and return or exchange).
const GIVEAWAY_CC_EMAIL = (process.env.GIVEAWAY_CC_EMAIL || 'lynsey.usher@auroravisiongroup.com').trim();
const GIVEAWAY_TYPES = ['Stock Out - Giveaway/Merchandise', 'Giveaway/Merchandise Return or Exchange'];
function isGiveawayEmail(subject) {
  const m = /REQ-\d+/.exec(String(subject || ''));
  if (!m) return false;
  try { const r = getRequest(m[0]); return !!r && GIVEAWAY_TYPES.includes(r.type); } catch (e) { return false; }
}

// Many hosts (Render included, on every plan) block outbound SMTP ports
// (25/465/587) to prevent spam - an SMTP connection to smtp.resend.com will
// just time out there, even though it works fine from a local machine.
// Resend also offers a plain HTTPS API that isn't blocked anywhere, so when
// the configured host is Resend's, we send through that API instead of
// opening an SMTP socket. EMAIL_PASS doubles as the Resend API key (it
// already is one - that's what EMAIL_USER=resend / EMAIL_PASS=re_... means).
const RESEND_API_KEY = process.env.EMAIL_PASS;
const USE_RESEND_API = /resend\.com/i.test(process.env.EMAIL_HOST || '') && !!RESEND_API_KEY;

// Option B (no domain / no IT needed): a tiny Google Apps Script "relay" that
// sends the mail from a Gmail account over plain HTTPS. Set EMAIL_WEBHOOK_URL
// (the Web app URL) and EMAIL_WEBHOOK_SECRET (any long password, also pasted
// into the script). See email-relay/README.md. Takes priority over Resend.
const WEBHOOK_URL = (process.env.EMAIL_WEBHOOK_URL || '').trim();
const WEBHOOK_SECRET = process.env.EMAIL_WEBHOOK_SECRET || '';
const USE_WEBHOOK = !!WEBHOOK_URL && !!WEBHOOK_SECRET;
const REPLY_TO = (process.env.EMAIL_REPLY_TO || '').trim();

async function sendViaWebhook({ to, cc, subject, html, attachments }) {
  const payload = {
    secret: WEBHOOK_SECRET,
    to: toAddressArray(to).join(','),
    cc: toAddressArray(cc).join(','),
    subject,
    html,
    fromName: FROM_NAME,
    replyTo: REPLY_TO,
    attachments: (attachments || []).map((a) => {
      let buf = null;
      if (a.path) buf = fs.readFileSync(a.path);
      else if (a.content) buf = Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content);
      return { filename: a.filename, content: buf ? buf.toString('base64') : '' };
    })
  };
  const res = await fetch(WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // avoids a CORS-style preflight; body is JSON text
    body: JSON.stringify(payload),
    redirect: 'follow'
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch (e) { /* not JSON */ }
  if (!res.ok || !data.ok) throw new Error(`Email relay ${res.status}: ${data.error || text.slice(0, 200)}`);
  return data;
}

let transporter = null;
function getTransporter() {
  if (transporter) return transporter;
  if (!process.env.EMAIL_HOST || !process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
    return null; // not configured - outbox fallback only
  }
  transporter = nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port: Number(process.env.EMAIL_PORT) || 465,
    secure: Number(process.env.EMAIL_PORT) !== 587,
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });
  return transporter;
}

function toAddressArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return String(value).split(',').map((s) => s.trim()).filter(Boolean);
}

async function sendViaResendApi({ to, cc, subject, html, attachments }) {
  const payload = {
    from: `${FROM_NAME} <${FROM_ADDRESS}>`,
    to: toAddressArray(to),
    subject,
    html
  };
  const ccArr = toAddressArray(cc);
  if (ccArr.length) payload.cc = ccArr;

  if (attachments && attachments.length) {
    payload.attachments = attachments.map((a) => {
      let content;
      if (a.path) {
        content = fs.readFileSync(a.path).toString('base64');
      } else if (a.content) {
        content = Buffer.isBuffer(a.content) ? a.content.toString('base64') : Buffer.from(a.content).toString('base64');
      }
      return { filename: a.filename, content };
    });
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Resend API ${res.status}: ${errText}`);
  }
  return res.json();
}

function writeToOutbox({ to, cc, subject, html }) {
  try {
    const safeSubject = String(subject || 'no-subject').replace(/[^a-z0-9]+/gi, '_').slice(0, 60);
    const fileName = `${Date.now()}_${safeSubject}.html`;
    const filePath = path.join(OUTBOX_DIR, fileName);
    const header = `<!--\nTO: ${to}\nCC: ${cc || ''}\nSUBJECT: ${subject}\n-->\n`;
    fs.writeFileSync(filePath, header + html);
    console.log(`[email] No SMTP configured (or send failed) - wrote to outbox: ${filePath}`);
  } catch (e) {
    console.error('[email] Failed to write outbox fallback:', e.message);
  }
}

/**
 * sendEmail - the single place all outgoing mail goes through.
 *
 * @param {Object} opts
 * @param {string|string[]} opts.to
 * @param {string} opts.subject
 * @param {string} opts.html
 * @param {Array}  [opts.attachments] - nodemailer-style attachments [{filename, path|content}]
 * @param {boolean} [opts.includeManagerCc=true] - set false only for emails that are
 *        NOT part of a request's lifecycle (e.g. internal admin/system emails that
 *        have nothing to do with a specific request).
 * @param {string|string[]} [opts.extraCc] - any additional CC addresses for this send.
 */
async function sendEmailRaw({ to, subject, html, attachments, includeManagerCc = true, extraCc }) {
  // Built once, outside the try/catch, so the outbox fallback below sends
  // to exactly the same CC list as a real send would have - a prior bug
  // here dropped extraCc (e.g. Chris) whenever the send failed and fell
  // back to the outbox, even though a successful send included it fine.
  const ccList = [];
  const lynsey = GIVEAWAY_CC_EMAIL.toLowerCase();
  const giveaway = isGiveawayEmail(subject);
  // The manager CC address is skipped when it is Lynsey herself, unless the request is a giveaway one.
  if (includeManagerCc && MANAGER_CC_EMAIL && (giveaway || MANAGER_CC_EMAIL.toLowerCase() !== lynsey)) ccList.push(MANAGER_CC_EMAIL);
  if (giveaway && includeManagerCc && GIVEAWAY_CC_EMAIL && !ccList.some((x) => x.toLowerCase() === lynsey)) ccList.push(GIVEAWAY_CC_EMAIL);
  if (extraCc) {
    const extras = Array.isArray(extraCc) ? extraCc : [extraCc];
    for (const e of extras) if (e && !ccList.includes(e)) ccList.push(e);
  }
  const cc = ccList.length ? ccList.join(', ') : undefined;

  try {
    if (USE_WEBHOOK) {
      await sendViaWebhook({ to, cc, subject, html, attachments });
      console.log(`[email] Sent via Gmail relay "${subject}" to ${to}${cc ? ' (cc: ' + cc + ')' : ''}`);
      return { delivered: true };
    }
    if (USE_RESEND_API) {
      await sendViaResendApi({ to, cc, subject, html, attachments });
      console.log(`[email] Sent via Resend API "${subject}" to ${to}${cc ? ' (cc: ' + cc + ')' : ''}`);
      return { delivered: true };
    }

    const mailOptions = {
      from: `"${FROM_NAME}" <${FROM_ADDRESS}>`,
      to,
      cc,
      subject,
      html,
      attachments
    };

    const t = getTransporter();
    if (!t) {
      writeToOutbox({ to, cc, subject, html });
      return { delivered: false, outbox: true };
    }

    await t.sendMail(mailOptions);
    console.log(`[email] Sent "${subject}" to ${to}${cc ? ' (cc: ' + cc + ')' : ''}`);
    return { delivered: true };
  } catch (err) {
    console.error('[email] Send failed, falling back to outbox:', err.message);
    try {
      writeToOutbox({ to, cc, subject, html });
    } catch (e2) {
      console.error('[email] Outbox fallback also failed:', e2.message);
    }
    return { delivered: false, error: err.message };
  }
}

// ---- Email log: every send is recorded so failures are visible in the app ----
const EMAIL_LOG = [];      // newest first, last 150 (kept in memory)
const FAILED_QUEUE = new Map(); // id -> original options, for "Resend failed"
let emailSeq = 0;
async function sendEmail(opts) {
  const startedAt = new Date().toISOString();
  let result;
  try { result = await sendEmailRaw(opts); } catch (e) { result = { delivered: false, error: e.message }; }
  const id = ++emailSeq;
  EMAIL_LOG.unshift({ id, at: startedAt, to: String(Array.isArray(opts.to) ? opts.to.join(', ') : opts.to || ''), subject: opts.subject, delivered: !!result.delivered, error: result.error || (result.delivered ? null : 'No email service configured') });
  if (EMAIL_LOG.length > 150) EMAIL_LOG.pop();
  if (!result.delivered) { FAILED_QUEUE.set(id, opts); if (FAILED_QUEUE.size > 60) FAILED_QUEUE.delete(FAILED_QUEUE.keys().next().value); }
  return result;
}
function getEmailLog() { return EMAIL_LOG.map((e) => ({ ...e, canRetry: FAILED_QUEUE.has(e.id) })); }
async function retryFailedEmails() {
  let sent = 0; let failed = 0;
  for (const [id, opts] of [...FAILED_QUEUE.entries()]) {
    FAILED_QUEUE.delete(id);
    const entry = EMAIL_LOG.find((e) => e.id === id);
    const r = await sendEmail(opts);
    if (r.delivered) { sent++; if (entry) entry.error = 'Resent OK later'; } else failed++;
  }
  return { sent, failed };
}
function emailMode() {
  if (USE_WEBHOOK) return 'Gmail relay (Google script)';
  if (USE_RESEND_API) return 'Resend (only delivers to the Resend account owner until a domain is verified)';
  if (getTransporter()) return 'SMTP';
  return 'NOT CONFIGURED (emails are only saved on the server)';
}
module.exports = { sendEmail, getEmailLog, retryFailedEmails, MANAGER_CC_EMAIL, emailMode, USE_WEBHOOK, WEBHOOK_URL_SET: !!WEBHOOK_URL, WEBHOOK_SECRET_SET: !!WEBHOOK_SECRET };
