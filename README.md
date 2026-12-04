# GearLog

Scan-to-sign-in/out tracking for rented equipment. Every item gets a QR code and/or NFC tag. When someone scans it, their phone opens a page showing whether the item is available, theirs, or with someone else, and they confirm with one tap. Every session is stored in a database. The admin dashboard shows who has what, and the history can be exported to CSV for spreadsheets.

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

| Situation | What the scanner sees |
|---|---|
| First scan on this phone | Enter phone number, then a 6-digit code by text. Done once per phone (cookie lasts 1 year). |
| Item is available | **Sign in · I'm taking it** |
| You have it | **Sign out · I'm returning it**. If you signed in under 2 minutes ago, a note says an accidental double scan changed nothing. |
| You have it, but you forgot to sign out last time | Under **Forgot to sign out last time?**: **Start a new session**. The old session is recorded as "forgot to sign out". |
| Someone else has it | **I have it now · take over**. They're signed out and get a text. |
| Nobody signs out for `MAX_SESSION_HOURS` | Session ends automatically and is recorded as "timeout". The person gets a text. |

A scan never changes anything without a tap, so double scans can't silently flip the state. The database also enforces at most one open session per item, so two people tapping at the same moment can't both get it.

How each session ended is recorded as one of: `returned`, `handoff`, `forgot`, `timeout`, `admin`. The admin dashboard and CSV export show it.

## Tags

- **QR:** use **Print all labels** in the admin dashboard, or **Label** for a single item. Laminate the labels or print them on outdoor vinyl.
- **NFC:** buy NTAG213 or NTAG215 stickers (use "on-metal" tags for metal tools). Write each item's URL, shown under its QR code, to the tag as a URL record with a free app such as *NFC Tools*. iPhone XS and newer and nearly all Android phones open it with a tap.
- Item IDs are part of the URLs, so **don't change an item's ID after printing its tags**.

## Going live

1. **Hosting:** deploy to a server that keeps a disk, such as Railway, Render (with a disk), Fly.io (with a volume) or a small VPS. Set `PUBLIC_URL=https://your-domain` before printing labels, because the QR codes contain that URL.
2. **Texts:** create a Twilio account, buy a number, and set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM`. In the US you also need A2P 10DLC registration, or use a toll-free number with toll-free verification, or carriers block the texts.
3. Set a strong `ADMIN_PASSWORD`.
4. Back up `data/gearlog.db`, or periodically download the CSV export.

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
test/            rules tests
```
