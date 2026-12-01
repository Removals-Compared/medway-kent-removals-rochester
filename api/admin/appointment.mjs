import { requireAuth } from './_session.mjs';
import { getQuote, createAppointment, updateAppointment, fetchMovesOnDate,
  getAppointment, deleteAppointment, updateQuote, appendNote, logActivity } from './_db.mjs';
import { createEvent, updateEvent, deleteEvent } from './_gcal.mjs';
import { rescheduleAppointment, removeAppointment } from './_appt-actions.mjs';
import { sendSurveyConfirmation, sendMoveConfirmation, sendPackingConfirmation, sendRescheduleNotice, sendCancellationNotice } from './_email.mjs';

export default async function handler(req, res) {
  const role = requireAuth(req, res);
  if (!role) return;
  const actor = role === 'staff' ? (req._staffName || 'staff') : (process.env.ADMIN_NAME || 'Amos Osho');
  const deps = { getAppointment, updateAppointment, deleteAppointment, getQuote, updateQuote,
    appendNote, logActivity, updateEvent, deleteEvent, sendRescheduleNotice, sendCancellationNotice };

  // DELETE: "Remove" takes a booking off silently (made by mistake, a
  // duplicate). With ?notify=1 it is "Cancel booking": the same removal plus
  // a cancellation email to the customer. Admin only, like every other delete.
  if (req.method === 'DELETE') {
    try {
      if (role === 'staff') return res.status(403).json({ error: 'removing a booking is not available on the staff login' });
      const id = (req.body && req.body.id) || req.query.id;
      const out = await removeAppointment(deps, { id, actor, notify: req.query.notify === '1' });
      return res.status(out.status).json(out.body);
    } catch (e) {
      console.error('appointment.js DELETE', e);
      return res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  }

  // PATCH with scheduled_for: move a booking to a new date/time. The customer
  // is emailed the new date only when notify is true (a tick box on the page).
  if (req.method === 'PATCH' && req.body && req.body.scheduled_for !== undefined) {
    try {
      const out = await rescheduleAppointment(deps, { id: req.body.id, scheduled_for: req.body.scheduled_for, actor, notify: req.body.notify === true });
      return res.status(out.status).json(out.body);
    } catch (e) {
      console.error('appointment.js reschedule', e);
      return res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  }

  // PATCH: save the crew assigned to an existing booking. Crew is internal
  // only — it never reaches the customer confirmation emails.
  if (req.method === 'PATCH') {
    try {
      const { id, crew } = req.body || {};
      if (!id || !Array.isArray(crew)) return res.status(400).json({ error: 'id and crew[] are required' });
      // Entries are {name, role}; plain-string names are accepted for
      // backward compatibility and stored without a role.
      const clean = crew.map((e) => {
        const name = String((e && e.name) ?? e ?? '').trim().slice(0, 60);
        const role = String((e && e.role) || '').trim().slice(0, 40);
        return name ? { name, role } : null;
      }).filter(Boolean).slice(0, 20);
      const appt = await updateAppointment(id, { crew: clean });
      if (!appt) return res.status(404).json({ error: 'appointment not found' });
      return res.status(200).json({ ok: true, appointment: appt });
    } catch (e) {
      console.error('appointment.js PATCH', e);
      return res.status(500).json({ ok: false, error: String(e.message || e) });
    }
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });

  const errors = [];
  try {
    const { lead_id, type, scheduled_for, duration_minutes, address, notes } = req.body || {};
    if (!lead_id || !type || !scheduled_for) {
      return res.status(400).json({ error: 'lead_id, type and scheduled_for are required' });
    }
    if (!['survey', 'move', 'packing'].includes(type)) {
      return res.status(400).json({ error: 'type must be survey, move or packing' });
    }

    // Always store UTC ISO 8601 so Supabase is consistent.
    const iso = new Date(scheduled_for).toISOString();
    const duration = Number(duration_minutes) || 60;

    const quote = await getQuote(lead_id);

    // Double-booking check: other moves already in the diary that day.
    let conflicts = [];
    if (type === 'move') {
      try {
        const clash = await fetchMovesOnDate(iso.slice(0, 10), lead_id);
        for (const c of clash) {
          const other = await getQuote(c.lead_id).catch(() => null);
          conflicts.push((other && other.name) || 'another customer');
        }
      } catch {}
    }

    // 1. Save the appointment first — this must never be blocked by GCal/email.
    let appt = await createAppointment({
      lead_id: Number(lead_id),
      type,
      scheduled_for: iso,
      duration_minutes: duration,
      address: address || null,
      notes: notes || null,
    });

    // 2. Google Calendar — tolerate failure.
    try {
      const eventId = await createEvent({ quote, type, startISO: iso, duration, address, notes });
      if (eventId) appt = await updateAppointment(appt.id, { gcal_event_id: eventId });
    } catch (e) {
      errors.push({ step: 'gcal', message: String(e.message || e) });
    }

    // 3. Customer confirmation email — tolerate failure.
    try {
      if (quote && quote.email) {
        if (type === 'survey') await sendSurveyConfirmation(quote, appt);
        else if (type === 'packing') await sendPackingConfirmation(quote, appt);
        else await sendMoveConfirmation(quote, appt);
        appt = await updateAppointment(appt.id, { email_sent: true });
      } else {
        errors.push({ step: 'email', message: 'no customer email on file' });
      }
    } catch (e) {
      errors.push({ step: 'email', message: String(e.message || e) });
    }

    return res.status(200).json({ ok: true, appointment: appt, errors, conflicts });
  } catch (e) {
    console.error('appointment.js', e);
    return res.status(500).json({ ok: false, error: String(e.message || e), errors });
  }
}
