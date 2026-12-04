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
    lastEnded: db.prepare(
      'SELECT * FROM rentals WHERE item_id = ? AND phone = ? AND ended_at IS NOT NULL ORDER BY ended_at DESC, id DESC LIMIT 1'
    ),
    relabel: db.prepare('UPDATE rentals SET end_reason = ? WHERE id = ?'),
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

  // One scan does whatever fits the item's current state:
  //   nobody has it          -> sign in
  //   someone else has it    -> sign them out, sign this person in (handoff)
  //   this person has it     -> sign out, unless they signed in less than
  //                             dupMs ago (an accidental double scan is ignored)
  const scan = db.transaction((itemId, phone, { dupMs = 60 * 1000 } = {}) => {
    requireItem(itemId);
    const cur = active(itemId);
    const t = now();
    if (!cur) {
      q.start.run(itemId, phone, t);
      return { action: 'signed_in', rental: active(itemId) };
    }
    if (cur.phone !== phone) {
      q.end.run(t, 'handoff', cur.id);
      q.start.run(itemId, phone, t);
      return { action: 'took_over', previous: cur, rental: active(itemId) };
    }
    if (t - cur.started_at < dupMs) return { action: 'duplicate', rental: cur };
    q.end.run(t, 'returned', cur.id);
    return { action: 'signed_out', ended: cur };
  });

  // The "Still using it?" button shown after a scan signs someone out. This is the
  // forgot-to-sign-out case: they returned it earlier without scanning, took it again,
  // and their scan just signed them out. Re-label that session 'forgot' (its real end
  // time is unknown) and start a new one.
  const resume = db.transaction((itemId, phone, { withinMs = 10 * 60 * 1000 } = {}) => {
    requireItem(itemId);
    if (active(itemId)) throw new RentalError('held');
    const last = q.lastEnded.get(itemId, phone);
    const t = now();
    if (!last || last.end_reason !== 'returned' || t - last.ended_at > withinMs) throw new RentalError('too_late');
    q.relabel.run('forgot', last.id);
    q.start.run(itemId, phone, t);
    return { rental: active(itemId) };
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

  return { active, scan, resume, signIn, signOut, takeOver, adminEnd, sweepTimeouts };
}

module.exports = { createRentals, RentalError };
