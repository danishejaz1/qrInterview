// HTML templates. Everything from the database or the user goes through h() for escaping.

const h = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const APP = process.env.APP_NAME || 'EquipmentLog';

// Changes on every server start. Appended to the stylesheet URL so browsers fetch
// fresh styles after an update, and used by the QR board to reload itself.
const BUILD = Date.now().toString(36);
const TZ = process.env.TZ || undefined;

// Item pictures are always our own paths (/demo/... or /images/...).
const imgSrc = (url) => (typeof url === 'string' && /^\/(demo|images)\/[\w.-]+$/.test(url) ? url : null);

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
  photo_saved: ['ok', 'Photo updated.'],
  bad_image: ['warn', 'The photo must be a PNG, JPEG or WebP under 5 MB.'],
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
<link rel="stylesheet" href="/style.css?v=${BUILD}">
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

function boardPage({ items, phone, devMode, msg }) {
  const cards = items
    .map(
      (it) => `<div class="qcard ${it.out ? 'is-out' : ''}" data-id="${h(it.id)}">
        ${imgSrc(it.image) ? `<div class="qphoto"><img src="${h(imgSrc(it.image))}" alt="${h(it.name)}"></div>` : ''}
        <a href="${h(it.url)}" class="qimg" title="Open (records a scan)"><img src="${it.qr}" alt="QR code for ${h(it.name)}"></a>
        <div class="qname">${h(it.name)}</div>
        <div class="qstatus">${it.out ? `<span class="pill">Out</span> <span class="qwho">${h(it.holder)} · ${h(it.since)}</span>` : '<span class="pill pill-free">Available</span>'}</div>
      </div>`
    )
    .join('');
  return layout({
    title: '',
    phone,
    devMode,
    wide: true,
    body: `${flash(msg)}
<section class="board-head">
  <p class="eyebrow">Live demo</p>
  <h1>Scan a code to <span class="grad">sign in or out</span>.</h1>
  <p class="muted">Point your phone camera at a QR code. First scan: sign in. Scan again: sign out. If someone else has it, your scan takes it over.</p>
</section>
<section class="qgrid">${cards || '<p class="muted">No items yet. Add some at <a href="/admin">/admin</a>.</p>'}</section>
<p class="fine center">Status updates live · <a href="/admin">Admin dashboard</a></p>
<script>
(function () {
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  async function tick() {
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      // The server restarted with a new version: reload to pick up changes.
      if (res.headers.get('X-Build') && res.headers.get('X-Build') !== '${BUILD}') return location.reload();
      const rows = await res.json();
      rows.forEach(function (r) {
        const card = document.querySelector('.qcard[data-id="' + CSS.escape(r.id) + '"]');
        if (!card) return location.reload();
        const was = card.classList.contains('is-out');
        card.classList.toggle('is-out', r.out);
        card.querySelector('.qstatus').innerHTML = r.out
          ? '<span class="pill">Out</span> <span class="qwho">' + esc(r.holder) + ' · ' + esc(r.since) + '</span>'
          : '<span class="pill pill-free">Available</span>';
        if (was !== r.out) { card.classList.remove('flash-change'); void card.offsetWidth; card.classList.add('flash-change'); }
      });
      if (rows.length !== document.querySelectorAll('.qcard').length) location.reload();
    } catch (e) {}
  }
  setInterval(tick, 2000);
})();
</script>`,
  });
}

// The confirmation screen shown after a scan. The scan itself already did the work.
const RESULT_TEXT = {
  signed_in: ['in', 'Signed in', "It's yours. Scan again when you return it."],
  took_over: ['in', 'Signed in', 'The previous person was signed out and got a text.'],
  duplicate: ['in', 'Already signed in', 'You scanned twice. Nothing changed.'],
  resumed: ['in', 'Signed back in', 'Your earlier session was marked "forgot to sign out".'],
  signed_out: ['out', 'Signed out', 'Thanks for returning it.'],
  held: ['warn', 'Someone else has it', 'Another person scanned it in the meantime. Scan again to take it over.'],
  too_late: ['warn', 'Too late to undo', 'Scan the tag again to sign in.'],
};

function resultPage({ item, action, active, phone, now, maxHours, devMode }) {
  const id = encodeURIComponent(item.id);
  let [kind, title, sub] = RESULT_TEXT[action] || [];
  if (!kind) {
    // Visited without a scan result, e.g. from a bookmark: just show the status.
    if (!active) [kind, title, sub] = ['out', 'Available', 'Scan the tag to sign in.'];
    else if (active.phone === phone) [kind, title, sub] = ['in', 'You have this', `Since ${fmtTime(active.started_at)}.`];
    else [kind, title, sub] = ['warn', 'In use', `By ${maskPhone(active.phone)} since ${fmtTime(active.started_at)}.`];
  }
  const icon = { in: '✓', out: '↩', warn: '!' }[kind];
  return layout({
    title: `${title} · ${item.name}`,
    phone,
    devMode,
    body: `
<section class="result result-${kind}">
  ${
    imgSrc(item.image)
      ? `<div class="result-photo"><img src="${h(imgSrc(item.image))}" alt="${h(item.name)}"><div class="result-icon result-badge" aria-hidden="true">${icon}</div></div>`
      : `<div class="result-icon" aria-hidden="true">${icon}</div>`
  }
  <h1>${h(title)}</h1>
  <p class="result-item">${h(item.name)}</p>
  <p class="muted">${h(sub)}</p>
  <p class="fine">${h(fmtTime(now))}${kind === 'in' ? ` · auto sign-out after ${h(maxHours)}h` : ''}</p>
  ${
    action === 'signed_out'
      ? `<form method="post" action="/i/${id}/resume" class="undo">
           <p class="muted small">Forgot to sign out last time, and you're using it now?</p>
           <button class="btn btn-ghost btn-small">I'm still using it · sign me back in</button>
         </form>`
      : ''
  }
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
  <p class="muted">We'll text you a 6-digit code. You only do this once on each phone. After that, scanning a tag records it automatically.</p>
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
        <td class="thumbcell">
          <form method="post" action="/admin/items/${encodeURIComponent(it.id)}/photo" enctype="multipart/form-data" class="thumbform" title="Change photo">
            <label class="thumb">
              ${imgSrc(it.image) ? `<img src="${h(imgSrc(it.image))}" alt="">` : '<span>+ Photo</span>'}
              <input type="file" name="photo" accept="image/png,image/jpeg,image/webp" onchange="this.form.submit()" hidden>
            </label>
          </form>
        </td>
        <td><a href="/i/${encodeURIComponent(it.id)}/done"><strong>${h(it.name)}</strong></a><div class="muted mono small">${h(it.id)}</div></td>
        <td>${
          out
            ? `<span class="pill ${age > overdueMs ? 'pill-warn' : 'pill-out'}">Out</span> <span class="mono">${h(it.phone)}</span>
               <div class="muted small">since ${h(fmtTime(it.started_at))} · ${h(fmtDuration(age))}</div>`
            : '<span class="pill pill-free">Available</span>'
        }</td>
        <td><div class="actions">
          ${out ? `<form method="post" action="/admin/items/${encodeURIComponent(it.id)}/end"><button class="btn btn-small btn-ghost">End session</button></form>` : ''}
          <a class="btn btn-small btn-ghost" href="/admin/labels?id=${encodeURIComponent(it.id)}" target="_blank">Label</a>
          <form method="post" action="/admin/items/${encodeURIComponent(it.id)}/delete" onsubmit="return confirm('Delete ${h(it.name.replace(/['"\\\n\r]/g, ''))} and its history?')"><button class="btn btn-small btn-danger">Delete</button></form>
        </div></td>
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
  <form method="post" action="/admin/items" class="row" enctype="multipart/form-data">
    <input name="name" placeholder="e.g. Sony FX3 Camera" required>
    <input name="id" placeholder="ID (optional, e.g. sony-fx3)" pattern="[a-zA-Z0-9_-]{1,40}">
    <label class="filepick">Photo (optional)<input type="file" name="photo" accept="image/png,image/jpeg,image/webp"></label>
    <button class="btn btn-small">Add</button>
  </form>
</section>

<section class="card">
  <h2>Equipment</h2>
  ${items.length ? `<div class="scroll"><table><thead><tr><th>Photo</th><th>Item</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">No items yet. Add one above.</p>'}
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
<link rel="stylesheet" href="/style.css?v=${BUILD}"></head>
<body class="print">
<div class="noprint printbar"><button class="btn btn-small" onclick="print()">Print</button>
<span class="muted">Write the URL under each code onto an NFC tag (NTAG213/215) with an app such as NFC Tools.</span></div>
<div class="labels">
${labels
  .map(
    (l) => `<div class="label">
      <div class="label-head"><span class="dot"></span>${h(APP)}</div>
      <img src="${l.qr}" alt="QR code for ${h(l.name)}">
      ${imgSrc(l.image) ? `<img class="label-photo" src="${h(imgSrc(l.image))}" alt="">` : ''}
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
  boardPage,
  BUILD,
  fmtDuration,
  resultPage,
  loginPage,
  verifyPage,
  adminLoginPage,
  adminPage,
  labelsPage,
  notFoundPage,
};
