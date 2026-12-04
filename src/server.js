const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const QRCode = require('qrcode');

const { openDb } = require('./db');
const { createRentals, RentalError } = require('./rentals');
const { sendSms, devMode } = require('./sms');
const views = require('./views');

// ---------- config ----------
const PORT = Number(process.env.PORT) || 3000;
const MAX_SESSION_HOURS = Number(process.env.MAX_SESSION_HOURS) || 24;
const DEFAULT_CC = process.env.DEFAULT_COUNTRY_CODE || '1';
const APP = process.env.APP_NAME || 'GearLog';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
const BASE_URL = (process.env.PUBLIC_URL || `http://${lanIp()}:${PORT}`).replace(/\/+$/, '');
const SECURE_COOKIES = BASE_URL.startsWith('https://');

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_MS = 30 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function lanIp() {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return 'localhost';
}

// ---------- data ----------
const db = openDb(process.env.DB_PATH || path.join(__dirname, '..', 'data', 'gearlog.db'));
const rentals = createRentals(db);

const q = {
  item: db.prepare('SELECT * FROM items WHERE id = ?'),
  addItem: db.prepare('INSERT INTO items (id, name, created_at) VALUES (?, ?, ?)'),
  delItem: db.prepare('DELETE FROM items WHERE id = ?'),
  itemsWithStatus: db.prepare(`
    SELECT i.*, r.phone, r.started_at
    FROM items i LEFT JOIN rentals r ON r.item_id = i.id AND r.ended_at IS NULL
    ORDER BY i.name COLLATE NOCASE`),
  mine: db.prepare(`
    SELECT r.*, i.name FROM rentals r JOIN items i ON i.id = r.item_id
    WHERE r.phone = ? AND r.ended_at IS NULL ORDER BY r.started_at DESC`),
  history: db.prepare(`
    SELECT r.*, i.name FROM rentals r JOIN items i ON i.id = r.item_id
    ORDER BY r.started_at DESC LIMIT ?`),
  session: db.prepare('SELECT phone FROM sessions WHERE token = ?'),
  addSession: db.prepare('INSERT INTO sessions (token, phone, created_at) VALUES (?, ?, ?)'),
  delSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  addUser: db.prepare('INSERT OR IGNORE INTO users (phone, created_at) VALUES (?, ?)'),
  otp: db.prepare('SELECT * FROM otps WHERE phone = ?'),
  putOtp: db.prepare(`INSERT INTO otps (phone, code_hash, expires_at, attempts, sent_at) VALUES (?, ?, ?, 0, ?)
    ON CONFLICT(phone) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, sent_at = excluded.sent_at`),
  bumpOtp: db.prepare('UPDATE otps SET attempts = attempts + 1 WHERE phone = ?'),
  delOtp: db.prepare('DELETE FROM otps WHERE phone = ?'),
};

// Codes kept in memory so dev mode can show them on screen. Never used when Twilio is set up.
const devCodes = new Map();
// Admin logins, kept in memory. A server restart logs the admin out.
const adminTokens = new Set();

// ---------- helpers ----------
function normalizePhone(raw) {
  const s = String(raw || '').trim();
  let digits = s.replace(/\D/g, '');
  if (!s.startsWith('+')) {
    if (DEFAULT_CC === '1' && digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
    digits = DEFAULT_CC + digits;
  }
  if (digits.length < 8 || digits.length > 15) return null;
  if (DEFAULT_CC === '1' && digits.startsWith('1') && digits.length !== 11) return null;
  return '+' + digits;
}

const hashCode = (phone, code) => crypto.createHash('sha256').update(`${phone}:${code}`).digest('hex');

// Only allow redirects within this site (blocks //evil.com style open redirects).
const safeNext = (n) => (typeof n === 'string' && /^\/(?![\/\\])/.test(n) ? n : '/');

const cookieOpts = (maxAgeMs) => ({ httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIES, maxAge: maxAgeMs });

const itemUrl = (id) => `${BASE_URL}/i/${encodeURIComponent(id)}`;

function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

function sweep() {
  const ended = rentals.sweepTimeouts(MAX_SESSION_HOURS * 3600 * 1000);
  for (const r of ended) {
    const item = q.item.get(r.item_id);
    notify(r.phone, `${APP}: your session for "${item?.name}" passed ${MAX_SESSION_HOURS}h and was ended automatically. If you still have it, scan it again.`);
  }
}

// Texts are best-effort: a failed text must never block signing in or out.
function notify(phone, body) {
  sendSms(phone, body).catch((e) => console.error('SMS failed:', e.message));
}

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.urlencoded({ extended: false, limit: '10kb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1h' }));

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  const tok = req.cookies.sid;
  req.phone = tok ? q.session.get(tok)?.phone || null : null;
  req.isAdmin = adminTokens.has(req.cookies.admin);
  next();
});

const render = (res, html, status = 200) => res.status(status).type('html').send(html);
const msgOf = (req) => (typeof req.query.m === 'string' ? req.query.m : '');

function requirePhone(req, res, next) {
  if (req.phone) return next();
  res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
}

// ----- home -----
app.get('/', (req, res) => {
  sweep();
  render(res, views.homePage({ phone: req.phone, mine: req.phone ? q.mine.all(req.phone) : [], now: Date.now(), msg: msgOf(req), devMode }));
});

// ----- phone verification -----
app.get('/login', (req, res) => {
  const next = safeNext(req.query.next);
  const m = next.match(/^\/i\/([^/?#]+)/);
  const item = m ? q.item.get(decodeURIComponent(m[1])) : null;
  render(res, views.loginPage({ next, msg: msgOf(req), devMode, itemName: item?.name }));
});

app.post('/login/send', async (req, res) => {
  const next = safeNext(req.body.next);
  const phone = normalizePhone(req.body.phone);
  if (!phone) return res.redirect(`/login?m=bad_phone&next=${encodeURIComponent(next)}`);

  const verifyUrl = `/login/verify?phone=${encodeURIComponent(phone)}&next=${encodeURIComponent(next)}`;
  const existing = q.otp.get(phone);
  if (existing && Date.now() - existing.sent_at < OTP_RESEND_MS) return res.redirect(verifyUrl + '&m=wait');

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  q.putOtp.run(phone, hashCode(phone, code), Date.now() + OTP_TTL_MS, Date.now());
  if (devMode) devCodes.set(phone, code);
  try {
    await sendSms(phone, `${code} is your ${APP} verification code. It expires in 10 minutes.`);
  } catch (e) {
    console.error('OTP SMS failed:', e.message);
    q.delOtp.run(phone);
    return res.redirect(`/login?m=sms_failed&next=${encodeURIComponent(next)}`);
  }
  res.redirect(verifyUrl);
});

app.get('/login/verify', (req, res) => {
  const phone = normalizePhone(req.query.phone);
  const next = safeNext(req.query.next);
  if (!phone) return res.redirect(`/login?next=${encodeURIComponent(next)}`);
  render(res, views.verifyPage({ phone, next, msg: msgOf(req), devMode, devCode: devMode ? devCodes.get(phone) : null }));
});

app.post('/login/verify', (req, res) => {
  const phone = normalizePhone(req.body.phone);
  const next = safeNext(req.body.next);
  const code = String(req.body.code || '').trim();
  const back = (m) => res.redirect(`/login/verify?phone=${encodeURIComponent(phone || '')}&next=${encodeURIComponent(next)}&m=${m}`);
  if (!phone) return res.redirect('/login');

  const otp = q.otp.get(phone);
  if (!otp || otp.expires_at < Date.now()) return back('bad_code');
  if (otp.attempts >= OTP_MAX_ATTEMPTS) return back('too_many');

  const ok = crypto.timingSafeEqual(Buffer.from(otp.code_hash, 'hex'), Buffer.from(hashCode(phone, code), 'hex'));
  if (!ok) {
    q.bumpOtp.run(phone);
    return back(otp.attempts + 1 >= OTP_MAX_ATTEMPTS ? 'too_many' : 'bad_code');
  }

  q.delOtp.run(phone);
  devCodes.delete(phone);
  q.addUser.run(phone, Date.now());
  const token = crypto.randomBytes(32).toString('base64url');
  q.addSession.run(token, phone, Date.now());
  res.cookie('sid', token, cookieOpts(365 * 24 * 3600 * 1000));
  res.redirect(next);
});

app.post('/logout', (req, res) => {
  if (req.cookies.sid) q.delSession.run(req.cookies.sid);
  res.clearCookie('sid');
  res.redirect('/?m=logged_out');
});

// ----- the page a tag opens -----
app.get('/i/:id', requirePhone, (req, res) => {
  sweep();
  const item = q.item.get(req.params.id);
  if (!item) return render(res, views.notFoundPage({ phone: req.phone, devMode }), 404);
  render(
    res,
    views.itemPage({ item, active: rentals.active(item.id), phone: req.phone, now: Date.now(), msg: msgOf(req), maxHours: MAX_SESSION_HOURS, devMode })
  );
});

// Every action redirects back to the item page (POST-redirect-GET), so a refresh never repeats it.
function itemAction(fn, okMsg) {
  return [
    requirePhone,
    (req, res) => {
      const id = req.params.id;
      const back = (m) => res.redirect(`/i/${encodeURIComponent(id)}?m=${m}`);
      try {
        const result = fn(id, req.phone);
        back(typeof okMsg === 'function' ? okMsg(result) : okMsg);
      } catch (e) {
        if (e instanceof RentalError) return e.code === 'no_item' ? res.redirect(`/i/${encodeURIComponent(id)}`) : back(e.code);
        throw e;
      }
    },
  ];
}

app.post('/i/:id/sign-in', ...itemAction((id, phone) => rentals.signIn(id, phone), (r) => (r.already ? 'already' : 'signed_in')));
app.post('/i/:id/sign-out', ...itemAction((id, phone) => rentals.signOut(id, phone), 'signed_out'));
app.post('/i/:id/restart', ...itemAction((id, phone) => rentals.restart(id, phone), 'restarted'));
app.post(
  '/i/:id/take-over',
  ...itemAction((id, phone) => {
    const r = rentals.takeOver(id, phone);
    const item = q.item.get(id);
    notify(r.previous.phone, `${APP}: "${item.name}" was taken over by ${views.maskPhone(phone)}, so you've been signed out. If that's wrong, contact the equipment manager.`);
    return r;
  }, 'took_over')
);

// ----- admin -----
function requireAdmin(req, res, next) {
  if (req.isAdmin) return next();
  res.redirect('/admin/login');
}

app.get('/admin/login', (req, res) => render(res, views.adminLoginPage({ msg: msgOf(req), devMode })));

app.post('/admin/login', (req, res) => {
  const given = crypto.createHash('sha256').update(String(req.body.password || '')).digest();
  const real = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (!crypto.timingSafeEqual(given, real)) return res.redirect('/admin/login?m=bad_password');
  const token = crypto.randomBytes(32).toString('base64url');
  adminTokens.add(token);
  res.cookie('admin', token, cookieOpts(12 * 3600 * 1000));
  res.redirect('/admin');
});

app.post('/admin/logout', (req, res) => {
  adminTokens.delete(req.cookies.admin);
  res.clearCookie('admin');
  res.redirect('/admin/login');
});

app.get('/admin', requireAdmin, (req, res) => {
  sweep();
  render(
    res,
    views.adminPage({
      items: q.itemsWithStatus.all(),
      history: q.history.all(200),
      now: Date.now(),
      maxHours: MAX_SESSION_HOURS,
      baseUrl: BASE_URL,
      msg: msgOf(req),
      devMode,
    })
  );
});

app.post('/admin/items', requireAdmin, (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 100);
  if (!name) return res.redirect('/admin?m=bad_item');
  let id = String(req.body.id || '').trim();
  if (id && !/^[a-zA-Z0-9_-]{1,40}$/.test(id)) return res.redirect('/admin?m=bad_item');
  if (!id) {
    const base = slugify(name) || 'item';
    id = base;
    for (let n = 2; q.item.get(id); n++) id = `${base}-${n}`;
  } else if (q.item.get(id)) {
    return res.redirect('/admin?m=item_exists');
  }
  q.addItem.run(id, name, Date.now());
  res.redirect('/admin?m=item_added');
});

app.post('/admin/items/:id/end', requireAdmin, (req, res) => {
  try {
    const { ended } = rentals.adminEnd(req.params.id);
    const item = q.item.get(req.params.id);
    notify(ended.phone, `${APP}: your session for "${item?.name}" was ended by the equipment manager.`);
    res.redirect('/admin?m=admin_ended');
  } catch (e) {
    if (e instanceof RentalError) return res.redirect('/admin?m=not_held');
    throw e;
  }
});

app.post('/admin/items/:id/delete', requireAdmin, (req, res) => {
  q.delItem.run(req.params.id);
  res.redirect('/admin?m=item_deleted');
});

app.get('/admin/labels', requireAdmin, async (req, res) => {
  const items = req.query.id ? [q.item.get(String(req.query.id))].filter(Boolean) : db.prepare('SELECT * FROM items ORDER BY name COLLATE NOCASE').all();
  const labels = await Promise.all(
    items.map(async (it) => ({
      name: it.name,
      url: itemUrl(it.id),
      qr: await QRCode.toDataURL(itemUrl(it.id), { margin: 1, width: 360, errorCorrectionLevel: 'M', color: { dark: '#1a1a1a', light: '#ffffff' } }),
    }))
  );
  res.type('html').send(views.labelsPage({ labels }));
});

app.get('/admin/export.csv', requireAdmin, (req, res) => {
  const rows = db
    .prepare(`SELECT i.name AS item, r.item_id, r.phone, r.started_at, r.ended_at, r.end_reason
              FROM rentals r JOIN items i ON i.id = r.item_id ORDER BY r.started_at DESC`)
    .all();
  // Prefix cells that start with = + - @ so spreadsheet apps don't run them as formulas.
  // Phone numbers are validated as + and digits, so they skip this and stay readable.
  const cell = (v, guard = true) => {
    let s = String(v ?? '');
    if (guard && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const iso = (ms) => (ms ? new Date(ms).toISOString() : '');
  const lines = [
    ['item', 'item_id', 'phone', 'signed_in', 'signed_out', 'how_it_ended', 'minutes'].map((v) => cell(v)).join(','),
    ...rows.map((r) =>
      [r.item, r.item_id, r.phone, iso(r.started_at), iso(r.ended_at), views.REASONS[r.end_reason] || '', r.ended_at ? Math.round((r.ended_at - r.started_at) / 60000) : '']
        .map((v, i) => cell(v, i !== 2))
        .join(',')
    ),
  ];
  res.set('Content-Disposition', `attachment; filename="gearlog-history-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.type('text/csv').send(lines.join('\n'));
});

// ----- errors -----
app.use((req, res) => render(res, views.notFoundPage({ phone: req.phone, devMode }), 404));
app.use((err, req, res, _next) => {
  console.error(err);
  res.status(500).type('text').send('Something went wrong.');
});

// ---------- start ----------
setInterval(() => {
  try {
    sweep();
  } catch (e) {
    console.error('sweep failed:', e);
  }
}, 60 * 1000).unref();

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`\n${APP} running`);
    console.log(`  On this computer:  http://localhost:${PORT}`);
    console.log(`  Phones and tags:   ${BASE_URL}`);
    console.log(`  Admin:             ${BASE_URL}/admin`);
    if (!process.env.ADMIN_PASSWORD) console.log(`  Admin password:    ${ADMIN_PASSWORD}   (set ADMIN_PASSWORD in .env to keep one)`);
    if (devMode) console.log('  SMS:               DEV MODE (codes shown on screen; add Twilio settings in .env to send real texts)');
    console.log('');
  });
}

module.exports = { app, normalizePhone, safeNext };
