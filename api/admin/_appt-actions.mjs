// ════════════════════════════════════════════════════════════
//  Silent changes to an existing booking: reschedule and remove.
//  Neither one ever emails the customer. Data access is passed in
//  (deps) so the rules can be tested without a database or Google.
// ════════════════════════════════════════════════════════════
const LABEL = { survey: 'Survey', packing: 'Packing day', move: 'Moving day' };

const fmt = (iso) => new Date(iso).toLocaleString('en-GB', {
  timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});

// The calendar day in the UK for a UTC instant, as YYYY-MM-DD.
const ukDay = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });

export async function rescheduleAppointment(deps, { id, scheduled_for, actor, notify = false }) {
  if (!id || !scheduled_for) return { status: 400, body: { error: 'id and scheduled_for are required' } };
  const when = new Date(scheduled_for);
  if (isNaN(when)) return { status: 400, body: { error: 'invalid date' } };
  const iso = when.toISOString();

  const before = await deps.getAppointment(id);
  if (!before) return { status: 404, body: { error: 'appointment not found' } };

  // 1. The booking itself. Must never be blocked by the calendar.
  const appointment = await deps.updateAppointment(id, { scheduled_for: iso });

  // 2. Google Calendar, without notifying the guest. Tolerate failure.
  const errors = [];
  if (before.gcal_event_id) {
    try {
      const end = new Date(when.getTime() + (Number(before.duration_minutes) || 60) * 60000);
      await deps.updateEvent(before.gcal_event_id, {
        start: { dateTime: iso, timeZone: 'Europe/London' },
        end: { dateTime: end.toISOString(), timeZone: 'Europe/London' },
      });
    } catch (e) {
      errors.push({ step: 'gcal', message: String(e.message || e) });
    }
  }

  // 3. A moving day carries the lead's move date with it.
  let quote = null;
  if (before.type === 'move') {
    try { quote = await deps.updateQuote(before.lead_id, { move_date: ukDay(iso), updated_at: new Date().toISOString() }); } catch {}
  }

  // 4. Customer email, only when asked for (notify === true). Never by default.
  let lead = quote;
  let emailed = false;
  if (notify === true) {
    try {
      if (!lead) lead = await deps.getQuote(before.lead_id);
      if (lead && lead.email) { await deps.sendRescheduleNotice(lead, appointment, before.scheduled_for); emailed = true; }
      else errors.push({ step: 'email', message: 'no customer email on file' });
    } catch (e) {
      errors.push({ step: 'email', message: String(e.message || e) });
    }
  }

  // 5. Audit trail.
  const label = LABEL[before.type] || 'Booking';
  const detail = `${label} moved from ${fmt(before.scheduled_for)} to ${fmt(iso)}`;
  try { await deps.appendNote(before.lead_id, `${detail} by ${actor} (${emailed ? 'customer emailed the new date' : 'customer not emailed'})`); } catch {}
  try {
    if (!lead) lead = await deps.getQuote(before.lead_id);
    await deps.logActivity({ actor, action: 'rescheduled booking', lead_id: before.lead_id, lead_name: lead && lead.name, detail });
  } catch {}

  return { status: 200, body: { ok: true, appointment, errors, emailed, move_date: quote ? quote.move_date : undefined } };
}

// notify === true is the "Cancel booking" button: same removal, plus an
// email telling the customer it is cancelled. Plain "Remove" never emails.
export async function removeAppointment(deps, { id, actor, notify = false }) {
  if (!id) return { status: 400, body: { error: 'id is required' } };
  const gone = await deps.deleteAppointment(id);
  if (!gone) return { status: 404, body: { error: 'appointment not found' } };

  const errors = [];
  if (gone.gcal_event_id) {
    try { await deps.deleteEvent(gone.gcal_event_id); }
    catch (e) { errors.push({ step: 'gcal', message: String(e.message || e) }); }
  }

  let lead = null;
  try { lead = await deps.getQuote(gone.lead_id); } catch {}

  let emailed = false;
  if (notify === true) {
    try {
      if (lead && lead.email) { await deps.sendCancellationNotice(lead, gone); emailed = true; }
      else errors.push({ step: 'email', message: 'no customer email on file' });
    } catch (e) {
      errors.push({ step: 'email', message: String(e.message || e) });
    }
  }

  const label = LABEL[gone.type] || 'Booking';
  const verb = notify === true ? 'cancelled' : 'removed';
  const detail = `${label} on ${fmt(gone.scheduled_for)} ${verb}`;
  try { await deps.appendNote(gone.lead_id, `${detail} by ${actor} (${emailed ? 'customer emailed the cancellation' : 'customer not emailed'})`); } catch {}
  try { await deps.logActivity({ actor, action: `${verb} booking`, lead_id: gone.lead_id, lead_name: lead && lead.name, detail }); } catch {}

  return { status: 200, body: { ok: true, removed: id, emailed, errors } };
}
