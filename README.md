# EquipmentLog

Scan-to-sign-in/out tracking for rented equipment. Every item gets a QR code and/or NFC tag. **Scanning it records the change right away, with no buttons to press**, and the phone shows a one-line confirmation. Every session is stored in a database. The admin dashboard shows who has what, and the history can be exported to CSV for spreadsheets.

Styled with the HackUTD palette: purple `#6C17FE` → pink `#F31667` gradient, orange `#FF7A1B` / amber `#FFA21F` accents, dark `#1A1A1A` / `#26232B` surfaces, cream `#F7F5EF` text, Satoshi font.

## Run it

Requires Node 22.9 or newer.

```bash
npm install
cp .env.example .env    # optional: edit settings
npm start
```

The terminal prints the admin URL and password. Open `/admin`, add some items, then click **Print all labels**.

To test with a real phone, keep the phone on the same Wi-Fi as your computer. The QR codes point to your computer's network address, which is detected automatically. Without Twilio set up, the app runs in **dev mode**: verification codes appear on screen and in the terminal instead of being texted.

```bash
npm test     # rules tests: sign in/out, take over, forgot, timeouts, double-booking
npm run dev  # restarts automatically when you edit files
```

## How it works

Scanning a tag opens `/i/<item-id>`. The backend records the scan and redirects to a confirmation screen, so refreshing that screen never records it twice.

| Scan | What gets recorded |
|---|---|
| First scan on a new phone | One-time phone verification by texted code (cookie lasts 1 year). Then the scan is recorded. |
| Item is free | **Signed in** to you |
| You have it | **Signed out** |
| You have it, scanned again within 60s | Nothing. It's treated as an accidental double scan. |
| Someone else has it | They're **signed out** (and get a text) and you're **signed in** |
| Nobody scans for `MAX_SESSION_HOURS` | Session ends automatically ("timeout"), and the person gets a text |

**Forgot to sign out:** if someone returned an item without scanning, then takes it again later and scans, that scan signs them out. The confirmation screen then shows **I'm still using it · sign me back in**, available for 10 minutes. Tapping it relabels the old session "forgot to sign out" and starts a new one.

The database enforces at most one open session per item, so two simultaneous scans can't both get it. Each session's ending is recorded as `returned`, `handoff`, `forgot`, `timeout` or `admin`, and shown in the dashboard and CSV export.

## Item photos

Each item can have a picture. It appears on the QR board, on the confirmation screen after a scan, in the admin dashboard and on printed labels.

- **Add or change one:** in `/admin`, click an item's photo box and choose a PNG, JPEG or WebP (up to 5 MB), or attach one when adding an item. Uploads are saved in `data/images/`.
- **Demo items:** use the original illustrations in `public/demo/`. The SVG sources are in `assets/demo-src/`.

## Tags

- **QR:** use **Print all labels** in the admin dashboard, or **Label** for a single item. Laminate the labels or print them on outdoor vinyl.
- **NFC:** buy NTAG213 or NTAG215 stickers (use "on-metal" tags for metal tools). Write each item's URL, shown under its QR code, to the tag as a URL record with a free app such as *NFC Tools*. iPhone XS and newer and nearly all Android phones open it with a tap.
- Item IDs are part of the URLs, so **don't change an item's ID after printing its tags**.

## Going live

1. **Hosting:** deploy to a server that keeps a disk, such as Railway, Render (with a disk), Fly.io (with a volume) or a small VPS. Set `PUBLIC_URL=https://your-domain` before printing labels, because the QR codes contain that URL.
2. **Texts:** create a Twilio account, buy a number, and set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM`. In the US you also need A2P 10DLC registration, or use a toll-free number with toll-free verification, or carriers block the texts.
3. Set a strong `ADMIN_PASSWORD`.
4. Back up `data/equipment-log.db`, or periodically download the CSV export.

## Known limits

- A photo of a QR code works from anywhere, so someone could sign in remotely. NFC requires being physically close.
- "Take over" trusts the person scanning. The text to the previous holder is how wrong takeovers get caught.
- There's a single admin password, and admin logins are kept in memory, so restarting the server logs the admin out.
- No offline mode: the scanner needs signal.

## Files

```
src/server.js    routes: login, item page, admin, labels, CSV export
src/rentals.js   sign-in/out rules (each action is one transaction)
src/db.js        SQLite schema
src/sms.js       Twilio sender (prints to terminal in dev mode)
src/views.js     HTML templates
public/style.css HackUTD theme
public/demo/      demo item illustrations (PNG)
assets/demo-src/  SVG sources for the illustrations
test/            rules tests
```
