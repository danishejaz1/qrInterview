const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createRentals } = require('../src/rentals');

function setup() {
  const db = openDb(':memory:');
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms) => (t += ms) };
  db.prepare('INSERT INTO items (id, name, created_at) VALUES (?, ?, ?)').run('drill', 'Drill', 0);
  return { db, clock, r: createRentals(db, { now: clock.now }) };
}

const A = '+15550000001';
const B = '+15550000002';

test('sign in, then sign out', () => {
  const { r } = setup();
  r.signIn('drill', A);
  assert.equal(r.active('drill').phone, A);
  r.signOut('drill', A);
  assert.equal(r.active('drill'), null);
});

test('signing in twice does not create a second session', () => {
  const { r, db } = setup();
  r.signIn('drill', A);
  assert.equal(r.signIn('drill', A).already, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM rentals').get().c, 1);
});

test('someone else cannot plain sign in while it is held', () => {
  const { r } = setup();
  r.signIn('drill', A);
  assert.throws(() => r.signIn('drill', B), { code: 'held_by_other' });
});

test('take over signs out the previous person and signs in the new one', () => {
  const { r, db } = setup();
  r.signIn('drill', A);
  const { previous } = r.takeOver('drill', B);
  assert.equal(previous.phone, A);
  assert.equal(r.active('drill').phone, B);
  const old = db.prepare('SELECT * FROM rentals WHERE phone = ?').get(A);
  assert.equal(old.end_reason, 'handoff');
});

test('restart closes the old session as forgot and opens a new one', () => {
  const { r, db, clock } = setup();
  r.signIn('drill', A);
  clock.advance(5 * 3600e3);
  r.restart('drill', A);
  const rows = db.prepare('SELECT * FROM rentals ORDER BY id').all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].end_reason, 'forgot');
  assert.equal(rows[1].ended_at, null);
});

test('cannot sign out an item you do not have', () => {
  const { r } = setup();
  assert.throws(() => r.signOut('drill', A), { code: 'not_yours' });
  r.signIn('drill', B);
  assert.throws(() => r.signOut('drill', A), { code: 'not_yours' });
});

test('sessions past the limit are auto-ended', () => {
  const { r, db, clock } = setup();
  r.signIn('drill', A);
  clock.advance(23 * 3600e3);
  assert.equal(r.sweepTimeouts(24 * 3600e3).length, 0);
  clock.advance(2 * 3600e3);
  assert.equal(r.sweepTimeouts(24 * 3600e3).length, 1);
  assert.equal(r.active('drill'), null);
  assert.equal(db.prepare('SELECT end_reason FROM rentals').get().end_reason, 'timeout');
});

test('database refuses two active sessions for one item', () => {
  const { db } = setup();
  const ins = db.prepare('INSERT INTO rentals (item_id, phone, started_at) VALUES (?, ?, ?)');
  ins.run('drill', A, 1);
  assert.throws(() => ins.run('drill', B, 2), /UNIQUE/);
});

test('unknown item is rejected', () => {
  const { r } = setup();
  assert.throws(() => r.signIn('nope', A), { code: 'no_item' });
});
