// HTML templates. Everything from the database or the user goes through h() for escaping.

const h = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const APP = process.env.APP_NAME || 'GearLog';
const TZ = process.env.TZ || undefined;

const maskPhone = (p) => '•••-' + String(p).slice(-4);

const fmtTime = (ms) =>
  new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TZ });

function fmtDuration(ms) {
  const m = Math.max(0, Math.floor(ms / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m`;
  const hrs = Math.floor(m / 60);
  if (hrs < 24) return `${hrs}h ${m % 60}m`;
  return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
}

const REASONS = {
  returned: 'Signed out',
  handoff: 'Handed off',
  forgot: 'Forgot to sign out',
  timeout: 'Auto-ended (time limit)',
  admin: 'Ended by admin',
};

const MESSAGES = {
  signed_in: ['ok', "You're signed in. Scan again when you return it."],
  already: ['info', 'You already have this item.'],
  signed_out: ['ok', 'Signed out. Thanks for returning it!'],
  restarted: ['ok', 'Your previous session was closed, and a new one has started.'],
  took_over: ['ok', "You're signed in. The previous person has been signed out."],
  held_by_other: ['warn', 'Someone else signed in to this item just now. Here is where it stands.'],
  not_yours: ['warn', "You don't have this item, so there's nothing to sign out."],
  not_held: ['info', 'Nobody has this item right now.'],
  already_yours: ['info', 'You already have this item.'],
  logged_out: ['info', 'Logged out on this phone.'],
  admin_ended: ['ok', 'Session ended.'],
  item_added: ['ok', 'Item added.'],
  item_deleted: ['ok', 'Item deleted.'],
  item_exists: ['warn', 'An item with that ID already exists.'],
  bad_item: ['warn', 'Enter an item name.'],
  bad_phone: ['warn', "That doesn't look like a valid phone number."],
  bad_code: ['warn', 'That code is wrong or has expired.'],
  too_many: ['warn', 'Too many wrong tries. Request a new code.'],
  wait: ['warn', 'Wait 30 seconds before requesting another code.'],
  sms_failed: ['warn', "We couldn't send the text. Try again in a moment."],
  bad_password: ['warn', 'Wrong password.'],
};

function flash(code) {
  const m = MESSAGES[code];
  return m ? `<div class="flash flash-${m[0]}">${h(m[1])}</div>` : '';
}

function layout({ title, body, phone, devMode, wide = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#1a1a1a">
<title>${h(title ? `${title} · ${APP}` : APP)}</title>
<link rel="preconnect" href="https://api.fontshare.com">
<link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=satoshi@400,500,700,900&display=swap">
<link rel="stylesheet" href="/style.css">
</head>
<body>
${devMode ? '<div class="devbar">DEV MODE · texts are not sent · codes are shown on screen</div>' : ''}
<header class="top">
  <a class="brand" href="/"><span class="dot"></span>${h(APP)}</a>
  ${phone ? `<form method="post" action="/logout" class="who"><span>${h(maskPhone(phone))}</span><button class="link">Log out</button></form>` : ''}
</header>
<main class="${wide ? 'wide' : ''}">
${body}
</main>
</body>
</html>`;
}

function homePage({ phone, mine, now, msg, devMode }) {
  const list = mine.length
    ? `<ul class="list">${mine
        .map(
          (r) => `<li>
            <a href="/i/${encodeURIComponent(r.item_id)}"><strong>${h(r.name)}</strong></a>
            <span class="muted">since ${h(fmtTime(r.started_at))} · ${h(fmtDuration(now - r.started_at))}</span>
          </li>`
        )
        .join('')}</ul>`
    : `<p class="muted">You don't have any equipment right now.</p>`;
  return layout({
    title: '',
    phone,
    devMode,
    body: `${flash(msg)}
<section class="card hero">
  <p class="eyebrow">Equipment sign-in</p>
  <h1>Scan a tag to <span class="grad">grab gear</span>.</h1>
  <p class="muted">Scan the QR code or tap the NFC tag on any item to sign in or out.</p>
</section>
${phone ? `<section class="card"><h2>Your equipment</h2>${list}</section>` : ''}`,
  });
}

function itemPage({ item, active, phone, now, msg, maxHours, devMode }) {
  const id = encodeURIComponent(item.id);
  const action = (path, label, cls = 'btn') =>
    `<form method="post" action="/i/${id}/${path}"><button class="${cls}">${label}</button></form>`;

  let state;
  if (!active) {
    state = `
      <div class="status status-free"><span class="pill">Available</span></div>
      ${action('sign-in', "Sign in · I'm taking it")}`;
  } else if (active.phone === phone) {
    const age = now - active.started_at;
    const justNow = age < 2 * 60 * 1000;
    state = `
      <div class="status status-mine">
        <span class="pill">You have this</span>
        <p>Signed in ${h(fmtTime(active.started_at))} · <strong>${h(fmtDuration(age))}</strong></p>
      </div>
      ${justNow ? `<p class="note">You signed in less than 2 minutes ago. If you scanned twice by accident, nothing has changed.</p>` : ''}
      ${action('sign-out', "Sign out · I'm returning it")}
      ${
        justNow
          ? ''
          : `<details class="forgot">
              <summary>Forgot to sign out last time?</summary>
              <p class="muted">If you returned it earlier without signing out and you're taking it again now, start a new session. The old one is marked "forgot to sign out".</p>
              ${action('restart', 'Start a new session', 'btn btn-ghost')}
            </details>`
      }`;
  } else {
    state = `
      <div class="status status-other">
        <span class="pill">In use</span>
        <p>Signed in by <strong>${h(maskPhone(active.phone))}</strong> since ${h(fmtTime(active.started_at))} · ${h(fmtDuration(now - active.started_at))}</p>
      </div>
      <p class="note">If you have this item now, take it over. This signs the other person out, and they'll get a text.</p>
      ${action('take-over', 'I have it now · take over')}`;
  }

  return layout({
    title: item.name,
    phone,
    devMode,
    body: `${flash(msg)}
<section class="card">
  <p class="eyebrow">Item · ${h(item.id)}</p>
  <h1>${h(item.name)}</h1>
  ${state}
  <p class="fine">Sessions end automatically after ${h(maxHours)} hours.</p>
</section>`,
  });
}

function loginPage({ next, msg, devMode, itemName }) {
  return layout({
    title: 'Verify your phone',
    devMode,
    body: `${flash(msg)}
<section class="card">
  <p class="eyebrow">${itemName ? h(itemName) : 'One-time setup'}</p>
  <h1>Verify your <span class="grad">phone</span></h1>
  <p class="muted">We'll text you a 6-digit code. You only do this once on each phone.</p>
  <form method="post" action="/login/send" class="stack">
    <input type="hidden" name="next" value="${h(next)}">
    <label>Phone number
      <input name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="(555) 123-4567" required autofocus>
    </label>
    <button class="btn">Text me a code</button>
  </form>
  <p class="fine">Your number is used only to record who has which equipment. Standard message rates may apply.</p>
</section>`,
  });
}

function verifyPage({ phone, next, msg, devMode, devCode }) {
  return layout({
    title: 'Enter code',
    devMode,
    body: `${flash(msg)}
<section class="card">
  <p class="eyebrow">Code sent to ${h(phone)}</p>
  <h1>Enter your <span class="grad">code</span></h1>
  ${devCode ? `<div class="flash flash-info">DEV MODE: your code is <strong class="mono">${h(devCode)}</strong></div>` : ''}
  <form method="post" action="/login/verify" class="stack">
    <input type="hidden" name="phone" value="${h(phone)}">
    <input type="hidden" name="next" value="${h(next)}">
    <label>6-digit code
      <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus class="mono code">
    </label>
    <button class="btn">Verify</button>
  </form>
  <a class="link" href="/login?next=${encodeURIComponent(next)}">Use a different number</a>
</section>`,
  });
}

function adminLoginPage({ msg, devMode }) {
  return layout({
    title: 'Admin',
    devMode,
    body: `${flash(msg)}
<section class="card">
  <h1>Admin</h1>
  <form method="post" action="/admin/login" class="stack">
    <label>Password <input name="password" type="password" required autofocus></label>
    <button class="btn">Log in</button>
  </form>
</section>`,
  });
}

function adminPage({ items, history, now, maxHours, baseUrl, msg, devMode }) {
  const overdueMs = maxHours * 3600 * 1000 * 0.75;
  const rows = items
    .map((it) => {
      const out = it.phone != null;
      const age = out ? now - it.started_at : 0;
      return `<tr>
        <td><a href="/i/${encodeURIComponent(it.id)}"><strong>${h(it.name)}</strong></a><div class="muted mono small">${h(it.id)}</div></td>
        <td>${
          out
            ? `<span class="pill ${age > overdueMs ? 'pill-warn' : 'pill-out'}">Out</span> <span class="mono">${h(it.phone)}</span>
               <div class="muted small">since ${h(fmtTime(it.started_at))} · ${h(fmtDuration(age))}</div>`
            : '<span class="pill pill-free">Available</span>'
        }</td>
        <td class="actions">
          ${out ? `<form method="post" action="/admin/items/${encodeURIComponent(it.id)}/end"><button class="btn btn-small btn-ghost">End session</button></form>` : ''}
          <a class="btn btn-small btn-ghost" href="/admin/labels?id=${encodeURIComponent(it.id)}" target="_blank">Label</a>
          <form method="post" action="/admin/items/${encodeURIComponent(it.id)}/delete" onsubmit="return confirm('Delete ${h(it.name.replace(/['"\\\n\r]/g, ''))} and its history?')"><button class="btn btn-small btn-danger">Delete</button></form>
        </td>
      </tr>`;
    })
    .join('');

  const hist = history
    .map(
      (r) => `<tr>
        <td>${h(r.name)}</td>
        <td class="mono">${h(r.phone)}</td>
        <td>${h(fmtTime(r.started_at))}</td>
        <td>${r.ended_at ? h(fmtTime(r.ended_at)) : '<span class="pill pill-out">Out now</span>'}</td>
        <td>${h(fmtDuration((r.ended_at || now) - r.started_at))}</td>
        <td>${r.end_reason ? `<span class="reason reason-${h(r.end_reason)}">${h(REASONS[r.end_reason] || r.end_reason)}</span>` : ''}</td>
      </tr>`
    )
    .join('');

  const outCount = items.filter((i) => i.phone != null).length;

  return layout({
    title: 'Admin',
    devMode,
    wide: true,
    body: `${flash(msg)}
<section class="card hero">
  <p class="eyebrow">Admin dashboard</p>
  <h1><span class="grad">${outCount}</span> of ${items.length} items out</h1>
  <div class="row">
    <a class="btn btn-small" href="/admin/labels" target="_blank">Print all labels</a>
    <a class="btn btn-small btn-ghost" href="/admin/export.csv">Export history (CSV)</a>
    <form method="post" action="/admin/logout"><button class="btn btn-small btn-ghost">Log out</button></form>
  </div>
  <p class="fine">Tags point to <span class="mono">${h(baseUrl)}/i/&lt;item-id&gt;</span></p>
</section>

<section class="card">
  <h2>Add item</h2>
  <form method="post" action="/admin/items" class="row">
    <input name="name" placeholder="e.g. DeWalt Drill #12" required>
    <input name="id" placeholder="ID (optional, e.g. drill-12)" pattern="[a-zA-Z0-9_-]{1,40}">
    <button class="btn btn-small">Add</button>
  </form>
</section>

<section class="card">
  <h2>Equipment</h2>
  ${items.length ? `<div class="scroll"><table><thead><tr><th>Item</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">No items yet. Add one above.</p>'}
</section>

<section class="card">
  <h2>Recent activity</h2>
  ${history.length ? `<div class="scroll"><table><thead><tr><th>Item</th><th>Phone</th><th>Signed in</th><th>Signed out</th><th>Duration</th><th>How it ended</th></tr></thead><tbody>${hist}</tbody></table></div>` : '<p class="muted">No activity yet.</p>'}
</section>`,
  });
}

function labelsPage({ labels }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Labels · ${h(APP)}</title>
<link rel="stylesheet" href="https://api.fontshare.com/v2/css?f[]=satoshi@500,900&display=swap">
<link rel="stylesheet" href="/style.css"></head>
<body class="print">
<div class="noprint printbar"><button class="btn btn-small" onclick="print()">Print</button>
<span class="muted">Write the URL under each code onto an NFC tag (NTAG213/215) with an app such as NFC Tools.</span></div>
<div class="labels">
${labels
  .map(
    (l) => `<div class="label">
      <div class="label-head"><span class="dot"></span>${h(APP)}</div>
      <img src="${l.qr}" alt="QR code for ${h(l.name)}">
      <div class="label-name">${h(l.name)}</div>
      <div class="label-cta">Scan or tap to sign in / out</div>
      <div class="label-url">${h(l.url)}</div>
    </div>`
  )
  .join('')}
</div>
</body></html>`;
}

function notFoundPage({ phone, devMode }) {
  return layout({
    title: 'Not found',
    phone,
    devMode,
    body: `<section class="card"><h1>Not found</h1><p class="muted">This tag isn't linked to any equipment. Tell the equipment manager.</p></section>`,
  });
}

module.exports = {
  h,
  maskPhone,
  REASONS,
  homePage,
  itemPage,
  loginPage,
  verifyPage,
  adminLoginPage,
  adminPage,
  labelsPage,
  notFoundPage,
};
