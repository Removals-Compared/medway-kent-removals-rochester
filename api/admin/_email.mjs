// ════════════════════════════════════════════════════════════
//  Customer confirmation emails via Gmail SMTP (nodemailer).
//  Env: GMAIL_USER, GMAIL_APP_PASS (a Gmail *App Password*, not the
//  account password — requires 2FA on the Gmail account).
//  If sends fail with 535-5.7.8, regenerate the App Password in Google
//  and update GMAIL_APP_PASS in Vercel, then redeploy.
// ════════════════════════════════════════════════════════════
import nodemailer from 'nodemailer';

const BRAND = 'Medway & Kent Removals';
const PHONE = '01634 971005';
const NAVY = '#0d1f3c';
const ORANGE = '#e04e1b';

function transport() {
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASS },
  });
}

// Generic Gmail sender used by every endpoint that previously posted to
// Resend. Attachments: [{ filename, content }] where content is base64.
// A bcc equal to the sending account is dropped (Gmail keeps a sent copy).
export async function sendMail({ to, cc, bcc, replyTo, subject, text, html, attachments, fromAddr }) {
  const user = process.env.GMAIL_USER;
  // fromAddr must be an alias configured on the Gmail account ("Send mail
  // as"), or Google rewrites the From back to the signed-in address.
  const msg = {
    from: `${BRAND} <${fromAddr || user}>`,
    to, subject, text, html,
    replyTo: replyTo || 'info@medwaykentremovals.co.uk',
  };
  if (cc && cc.length) msg.cc = cc;
  const bccSet = new Set((bcc || []).filter((a) => a && a.toLowerCase() !== String(user || '').toLowerCase()));
  if (bccSet.size) msg.bcc = [...bccSet];
  if (attachments && attachments.length) {
    msg.attachments = attachments.map((a) => ({ filename: a.filename, content: a.content, encoding: 'base64' }));
  }
  return transport().sendMail(msg);
}

function fmtDate(iso) {
  return new Date(iso).toLocaleString('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
}
function fmtTime(iso) {
  return new Date(iso).toLocaleString('en-GB', {
    timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit',
  });
}

function shell(heading, introLine, rows) {
  const rowsHtml = rows
    .filter((r) => r[1])
    .map(
      ([k, v]) => `
      <tr>
        <td style="padding:9px 0;border-bottom:1px solid #eee;color:#666;width:38%">${k}</td>
        <td style="padding:9px 0;border-bottom:1px solid #eee;font-weight:600;color:#111">${v}</td>
      </tr>`
    )
    .join('');

  return `
  <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
    <div style="background:${NAVY};padding:24px 32px;border-radius:8px 8px 0 0">
      <h1 style="color:#fff;font-size:20px;margin:0">${heading}</h1>
      <p style="color:#ff9a75;margin:6px 0 0;font-size:14px">${BRAND}</p>
    </div>
    <div style="background:#f8f8f8;padding:28px 32px;border:1px solid #e0e0e0;border-top:none;border-radius:0 0 8px 8px">
      <p style="font-size:15px;color:#222;margin:0 0 18px">${introLine}</p>
      <table style="width:100%;border-collapse:collapse;font-size:15px">${rowsHtml}</table>
      <p style="margin-top:22px;font-size:14px;color:#444;line-height:1.6">
        If anything needs to change, just reply to this email, or reach us whichever way suits you:
      </p>
      <div style="text-align:center;margin:18px 0 4px">
        <a href="tel:${PHONE.replace(/\s/g, '')}" style="background:${ORANGE};color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:9px;display:inline-block;margin:4px">&#128222; Call ${PHONE}</a>
        <a href="https://wa.me/447359917380" style="background:#1EBE57;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:9px;display:inline-block;margin:4px">&#128172; WhatsApp us</a>
      </div>
      <p style="margin-top:18px;font-size:12px;color:#999">${BRAND} · ${PHONE} · WhatsApp 07359 917380</p>
    </div>
  </div>`;
}

function textVersion(title, rows) {
  const lines = rows.filter((r) => r[1]).map(([k, v]) => `${k}: ${v}`);
  return [title, '', ...lines, '', `Questions? Call us on ${PHONE} or WhatsApp us on 07359 917380 (https://wa.me/447359917380).`, BRAND].join('\n');
}

export async function sendSurveyConfirmation(quote, appt) {
  const rows = [
    ['Date', fmtDate(appt.scheduled_for)],
    ['Time', fmtTime(appt.scheduled_for)],
    ['Address', appt.address || quote.from_postcode],
    ['Service', quote.service],
  ];
  const heading = 'Your pre-move survey is booked';
  const intro = `Hi ${quote.name || 'there'}, thanks for choosing ${BRAND}. We've booked your free pre-move survey — here are the details:`;
  await transport().sendMail({
    from: `${BRAND} <${process.env.GMAIL_USER}>`,
    to: quote.email,
    subject: `Survey confirmed — ${fmtDate(appt.scheduled_for)}`,
    text: textVersion(heading, rows),
    html: shell(heading, intro, rows),
  });
}

export async function sendPackingConfirmation(quote, appt) {
  const rows = [
    ['Packing date', fmtDate(appt.scheduled_for)],
    ['Start time', fmtTime(appt.scheduled_for)],
    ['Address', appt.address || quote.from_postcode],
    ['Moving date', quote.move_date ? fmtDate(quote.move_date) : ''],
  ];
  const heading = 'Your packing day is booked';
  const intro = `Hi ${quote.name || 'there'}, your packing day with ${BRAND} is confirmed. Our crew will pack everything safely so it is all ready for moving day:`;
  await transport().sendMail({
    from: `${BRAND} <${process.env.GMAIL_USER}>`,
    to: quote.email,
    subject: `Packing day confirmed — ${fmtDate(appt.scheduled_for)}`,
    text: textVersion(heading, rows),
    html: shell(heading, intro, rows),
  });
}

export async function sendMoveConfirmation(quote, appt) {
  const rows = [
    ['Moving date', fmtDate(appt.scheduled_for)],
    ['Start time', fmtTime(appt.scheduled_for)],
    ['Moving from', quote.from_postcode],
    ['Moving to', quote.to_postcode],
    ['Service', quote.service],
  ];
  const heading = 'Your moving date is confirmed';
  const intro = `Hi ${quote.name || 'there'}, your move with ${BRAND} is all booked in. Here's a summary:`;
  await transport().sendMail({
    from: `${BRAND} <${process.env.GMAIL_USER}>`,
    to: quote.email,
    subject: `Moving date confirmed — ${fmtDate(appt.scheduled_for)}`,
    text: textVersion(heading, rows),
    html: shell(heading, intro, rows),
  });
}

// Sent only when the admin ticks "Email the customer the new date" while
// rescheduling a booking. previousISO is the date it was moved from.
export async function sendRescheduleNotice(quote, appt, previousISO) {
  const what = appt.type === 'survey' ? 'survey' : appt.type === 'packing' ? 'packing day' : 'moving day';
  const label = what.charAt(0).toUpperCase() + what.slice(1);
  const rows = [
    [`New ${what === 'survey' ? 'survey' : what.replace(' day', '')} date`, fmtDate(appt.scheduled_for)],
    ['Start time', fmtTime(appt.scheduled_for)],
    ['Previously', previousISO ? `${fmtDate(previousISO)} at ${fmtTime(previousISO)}` : ''],
    ['Address', appt.address || quote.from_postcode],
  ];
  const heading = `Your ${what} has a new date`;
  const intro = `Hi ${quote.name || 'there'}, your ${what} with ${BRAND} has been moved. Here are the new details. If anything looks wrong, call us on ${PHONE}:`;
  await transport().sendMail({
    from: `${BRAND} <${process.env.GMAIL_USER}>`,
    to: quote.email,
    subject: `${label} moved to ${fmtDate(appt.scheduled_for)}`,
    text: textVersion(heading, rows),
    html: shell(heading, intro, rows),
  });
}

// Sent only by the "Cancel booking" button. "Remove" never emails.
export async function sendCancellationNotice(quote, appt) {
  const what = appt.type === 'survey' ? 'survey' : appt.type === 'packing' ? 'packing day' : 'moving day';
  const label = what.charAt(0).toUpperCase() + what.slice(1);
  const rows = [
    ['Cancelled', label],
    ['Was booked for', `${fmtDate(appt.scheduled_for)} at ${fmtTime(appt.scheduled_for)}`],
    ['Address', appt.address || quote.from_postcode],
  ];
  const heading = `Your ${what} has been cancelled`;
  const intro = `Hi ${quote.name || 'there'}, this confirms that your ${what} with ${BRAND} has been cancelled. If you were not expecting this, or would like to rebook, call us on ${PHONE}:`;
  await transport().sendMail({
    from: `${BRAND} <${process.env.GMAIL_USER}>`,
    to: quote.email,
    subject: `${label} cancelled, ${fmtDate(appt.scheduled_for)}`,
    text: textVersion(heading, rows),
    html: shell(heading, intro, rows),
  });
}
