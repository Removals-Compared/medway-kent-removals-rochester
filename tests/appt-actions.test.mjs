import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rescheduleAppointment, removeAppointment } from '../api/admin/_appt-actions.mjs';

// Fake data layer. `calls` records everything so a test can prove that no
// customer email function is ever reached (there is none in deps at all).
function fake(appts, { gcalFails = false, emailFails = false } = {}) {
  const calls = [];
  const store = new Map(appts.map((a) => [a.id, { ...a }]));
  const quote = { id: 360, name: 'Test Customer', email: 'c@example.com', move_date: '2026-12-09' };
  return {
    calls, store, quote,
    deps: {
      getAppointment: async (id) => (store.has(id) ? { ...store.get(id) } : null),
      updateAppointment: async (id, f) => { calls.push(['updateAppointment', id, f]); Object.assign(store.get(id), f); return store.get(id); },
      deleteAppointment: async (id) => { const a = store.get(id) || null; store.delete(id); calls.push(['deleteAppointment', id]); return a; },
      getQuote: async () => quote,
      updateQuote: async (id, f) => { calls.push(['updateQuote', id, f]); Object.assign(quote, f); return quote; },
      appendNote: async (id, text) => { calls.push(['appendNote', id, text]); },
      logActivity: async (row) => { calls.push(['logActivity', row]); },
      sendRescheduleNotice: async (lead, appt, prev) => { calls.push(['email', lead.email, appt.scheduled_for, prev]); if (emailFails) throw new Error('smtp down'); },
      sendCancellationNotice: async (lead, appt) => { calls.push(['cancel-email', lead.email, appt.id]); if (emailFails) throw new Error('smtp down'); },
      updateEvent: async (eid, patch) => { calls.push(['updateEvent', eid, patch]); if (gcalFails) throw new Error('gcal update 404'); return eid; },
      deleteEvent: async (eid) => { calls.push(['deleteEvent', eid]); if (gcalFails) throw new Error('gcal delete 500'); return true; },
    },
  };
}
const packing = { id: 'p1', lead_id: 360, type: 'packing', scheduled_for: '2026-12-07T10:00:00.000Z', duration_minutes: 240, gcal_event_id: 'ev-p', crew: [{ name: 'A', role: 'Mover' }] };
const move = { id: 'm1', lead_id: 360, type: 'move', scheduled_for: '2026-12-08T10:00:00.000Z', duration_minutes: 240, gcal_event_id: 'ev-m' };
const dupe = { ...move, id: 'm2', gcal_event_id: 'ev-m2' };

test('reschedule moves the booking and the calendar entry, keeps crew', async () => {
  const f = fake([packing]);
  const out = await rescheduleAppointment(f.deps, { id: 'p1', scheduled_for: '2026-12-09T10:00:00.000Z', actor: 'Amos' });
  assert.equal(out.status, 200);
  assert.equal(f.store.get('p1').scheduled_for, '2026-12-09T10:00:00.000Z');
  assert.deepEqual(f.store.get('p1').crew, packing.crew);
  const ev = f.calls.find((c) => c[0] === 'updateEvent');
  assert.equal(ev[1], 'ev-p');
  assert.equal(ev[2].start.dateTime, '2026-12-09T10:00:00.000Z');
  assert.equal(ev[2].end.dateTime, '2026-12-09T14:00:00.000Z');
  // a packing day does not touch the lead's move date
  assert.equal(f.calls.some((c) => c[0] === 'updateQuote'), false);
  assert.match(f.calls.find((c) => c[0] === 'appendNote')[2], /Packing day moved from .*7 Dec.* to .*9 Dec.*customer not emailed/);
});

test('rescheduling a moving day carries the lead move date', async () => {
  const f = fake([move]);
  const out = await rescheduleAppointment(f.deps, { id: 'm1', scheduled_for: '2026-12-10T10:00:00.000Z', actor: 'Amos' });
  assert.equal(out.body.move_date, '2026-12-10');
  assert.equal(f.quote.move_date, '2026-12-10');
});

test('move date uses the UK day, not the UTC day, in summer', async () => {
  const f = fake([{ ...move, scheduled_for: '2027-07-01T07:00:00.000Z' }]);
  // 00:30 on 3 July in the UK is 23:30 on 2 July UTC
  await rescheduleAppointment(f.deps, { id: 'm1', scheduled_for: '2027-07-02T23:30:00.000Z', actor: 'Amos' });
  assert.equal(f.quote.move_date, '2027-07-03');
});

test('reschedule still saves when the calendar fails, and says so', async () => {
  const f = fake([move], { gcalFails: true });
  const out = await rescheduleAppointment(f.deps, { id: 'm1', scheduled_for: '2026-12-10T10:00:00.000Z', actor: 'Amos' });
  assert.equal(out.status, 200);
  assert.equal(f.store.get('m1').scheduled_for, '2026-12-10T10:00:00.000Z');
  assert.equal(out.body.errors[0].step, 'gcal');
});

test('reschedule rejects bad input and unknown bookings', async () => {
  const f = fake([move]);
  assert.equal((await rescheduleAppointment(f.deps, { id: 'm1', scheduled_for: 'nonsense', actor: 'A' })).status, 400);
  assert.equal((await rescheduleAppointment(f.deps, { id: '', scheduled_for: '2026-12-10T10:00:00Z', actor: 'A' })).status, 400);
  assert.equal((await rescheduleAppointment(f.deps, { id: 'nope', scheduled_for: '2026-12-10T10:00:00Z', actor: 'A' })).status, 404);
  assert.equal(f.calls.length, 0);
});

test('remove deletes only the chosen booking and its calendar entry', async () => {
  const f = fake([move, dupe]);
  const out = await removeAppointment(f.deps, { id: 'm2', actor: 'Amos' });
  assert.equal(out.status, 200);
  assert.equal(f.store.has('m2'), false);
  assert.equal(f.store.has('m1'), true);
  assert.deepEqual(f.calls.filter((c) => c[0] === 'deleteEvent').map((c) => c[1]), ['ev-m2']);
  assert.match(f.calls.find((c) => c[0] === 'appendNote')[2], /Moving day on .*8 Dec.* removed by Amos \(customer not emailed\)/);
});

test('remove reports an unknown booking and a calendar failure', async () => {
  const f = fake([move], { gcalFails: true });
  assert.equal((await removeAppointment(f.deps, { id: 'nope', actor: 'A' })).status, 404);
  const out = await removeAppointment(f.deps, { id: 'm1', actor: 'A' });
  assert.equal(out.status, 200);
  assert.equal(out.body.errors[0].step, 'gcal');
});

test('reschedule never emails unless notify is exactly true', async () => {
  for (const notify of [undefined, false, 'true', 1]) {
    const f = fake([move]);
    const out = await rescheduleAppointment(f.deps, { id: 'm1', scheduled_for: '2026-12-10T10:00:00.000Z', actor: 'Amos', notify });
    assert.equal(out.body.emailed, false);
    assert.equal(f.calls.some((c) => c[0] === 'email'), false);
  }
});

test('reschedule with notify emails the new date and the old one', async () => {
  const f = fake([packing]);
  const out = await rescheduleAppointment(f.deps, { id: 'p1', scheduled_for: '2026-12-09T10:00:00.000Z', actor: 'Amos', notify: true });
  assert.equal(out.body.emailed, true);
  assert.deepEqual(f.calls.find((c) => c[0] === 'email'), ['email', 'c@example.com', '2026-12-09T10:00:00.000Z', '2026-12-07T10:00:00.000Z']);
  assert.match(f.calls.find((c) => c[0] === 'appendNote')[2], /customer emailed the new date/);
});

test('a failed or impossible email still moves the booking and is reported', async () => {
  const f = fake([packing], { emailFails: true });
  const out = await rescheduleAppointment(f.deps, { id: 'p1', scheduled_for: '2026-12-09T10:00:00.000Z', actor: 'Amos', notify: true });
  assert.equal(out.status, 200);
  assert.equal(out.body.emailed, false);
  assert.equal(out.body.errors[0].step, 'email');
  assert.match(f.calls.find((c) => c[0] === 'appendNote')[2], /customer not emailed/);
  const g = fake([packing]); g.quote.email = '';
  const o2 = await rescheduleAppointment(g.deps, { id: 'p1', scheduled_for: '2026-12-09T10:00:00.000Z', actor: 'Amos', notify: true });
  assert.equal(o2.body.errors[0].message, 'no customer email on file');
});

test('remove never emails unless notify is exactly true', async () => {
  for (const notify of [undefined, false, '1', 1]) {
    const f = fake([move]);
    const out = await removeAppointment(f.deps, { id: 'm1', actor: 'Amos', notify });
    assert.equal(out.body.emailed, false);
    assert.equal(f.calls.some((c) => c[0] === 'cancel-email' || c[0] === 'email'), false);
    assert.match(f.calls.find((c) => c[0] === 'appendNote')[2], /removed by Amos \(customer not emailed\)/);
  }
});

test('cancel removes the booking and emails the cancellation', async () => {
  const f = fake([move, dupe]);
  const out = await removeAppointment(f.deps, { id: 'm1', actor: 'Amos', notify: true });
  assert.equal(out.body.emailed, true);
  assert.equal(f.store.has('m1'), false);
  assert.equal(f.store.has('m2'), true);
  assert.deepEqual(f.calls.find((c) => c[0] === 'cancel-email'), ['cancel-email', 'c@example.com', 'm1']);
  assert.deepEqual(f.calls.filter((c) => c[0] === 'deleteEvent').map((c) => c[1]), ['ev-m']);
  assert.match(f.calls.find((c) => c[0] === 'appendNote')[2], /Moving day on .* cancelled by Amos \(customer emailed the cancellation\)/);
  assert.equal(f.calls.find((c) => c[0] === 'logActivity')[1].action, 'cancelled booking');
});

test('cancel still removes the booking when the email fails, and says so', async () => {
  const f = fake([move], { emailFails: true });
  const out = await removeAppointment(f.deps, { id: 'm1', actor: 'Amos', notify: true });
  assert.equal(out.status, 200);
  assert.equal(out.body.emailed, false);
  assert.equal(out.body.errors[0].step, 'email');
  assert.equal(f.store.has('m1'), false);
});
