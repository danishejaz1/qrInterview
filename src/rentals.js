// Sign-in / sign-out rules. Each action runs in one transaction, so two phones
// tapping at the same moment can't both end up holding the item.

class RentalError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function createRentals(db, { now = () => Date.now() } = {}) {
  const q = {
    active: db.prepare('SELECT * FROM rentals WHERE item_id = ? AND ended_at IS NULL'),
    start: db.prepare('INSERT INTO rentals (item_id, phone, started_at) VALUES (?, ?, ?)'),
    end: db.prepare('UPDATE rentals SET ended_at = ?, end_reason = ? WHERE id = ?'),
    item: db.prepare('SELECT * FROM items WHERE id = ?'),
    expired: db.prepare('SELECT * FROM rentals WHERE ended_at IS NULL AND started_at < ?'),
  };

  const requireItem = (itemId) => {
    const item = q.item.get(itemId);
    if (!item) throw new RentalError('no_item');
    return item;
  };

  const active = (itemId) => q.active.get(itemId) || null;

  // Take an item that nobody has.
  const signIn = db.transaction((itemId, phone) => {
    requireItem(itemId);
    const cur = active(itemId);
    if (cur && cur.phone === phone) return { rental: cur, already: true };
    if (cur) throw new RentalError('held_by_other');
    q.start.run(itemId, phone, now());
    return { rental: active(itemId), already: false };
  });

  // Return an item you have.
  const signOut = db.transaction((itemId, phone) => {
    requireItem(itemId);
    const cur = active(itemId);
    if (!cur || cur.phone !== phone) throw new RentalError('not_yours');
    q.end.run(now(), 'returned', cur.id);
    return { ended: cur };
  });

  // "I forgot to sign out last time and I'm using it again": end the old session
  // as 'forgot' (its real end time is unknown) and start a new one.
  const restart = db.transaction((itemId, phone) => {
    requireItem(itemId);
    const cur = active(itemId);
    if (!cur || cur.phone !== phone) throw new RentalError('not_yours');
    const t = now();
    q.end.run(t, 'forgot', cur.id);
    q.start.run(itemId, phone, t);
    return { ended: cur, rental: active(itemId) };
  });

  // Someone else has it, but I have it in my hands now: sign them out, sign me in.
  const takeOver = db.transaction((itemId, phone) => {
    requireItem(itemId);
    const cur = active(itemId);
    if (!cur) throw new RentalError('not_held');
    if (cur.phone === phone) throw new RentalError('already_yours');
    const t = now();
    q.end.run(t, 'handoff', cur.id);
    q.start.run(itemId, phone, t);
    return { previous: cur, rental: active(itemId) };
  });

  const adminEnd = db.transaction((itemId) => {
    const cur = active(itemId);
    if (!cur) throw new RentalError('not_held');
    q.end.run(now(), 'admin', cur.id);
    return { ended: cur };
  });

  // End sessions open longer than maxMs. Returns the sessions it ended.
  const sweepTimeouts = db.transaction((maxMs) => {
    const t = now();
    const rows = q.expired.all(t - maxMs);
    for (const r of rows) q.end.run(t, 'timeout', r.id);
    return rows;
  });

  return { active, signIn, signOut, restart, takeOver, adminEnd, sweepTimeouts };
}

module.exports = { createRentals, RentalError };
