// WSE Container System - Gmail email relay (Google Apps Script)
// Paste this whole file into a new Apps Script project, change SECRET below,
// then Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
const SECRET = 'CHANGE-THIS-TO-A-LONG-RANDOM-PASSWORD';

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.secret !== SECRET) return out({ ok: false, error: 'Wrong secret' });
    if (!d.to) return out({ ok: false, error: 'No recipient' });
    const opts = { to: d.to, subject: d.subject || '(no subject)', htmlBody: d.html || '', name: d.fromName || 'WSE Container Team' };
    if (d.cc) opts.cc = d.cc;
    if (d.replyTo) opts.replyTo = d.replyTo;
    if (d.attachments && d.attachments.length) {
      opts.attachments = d.attachments.filter(function (a) { return a.content; }).map(function (a) {
        return Utilities.newBlob(Utilities.base64Decode(a.content), MimeType.PDF, a.filename);
      });
    }
    MailApp.sendEmail(opts);
    return out({ ok: true });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

// Run this once from the editor to give the script permission to send mail.
function authorize() {
  MailApp.sendEmail(Session.getActiveUser().getEmail(), 'WSE relay works', 'The email relay is set up.');
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
