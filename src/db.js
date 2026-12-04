const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      phone      TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token      TEXT PRIMARY KEY,
      phone      TEXT NOT NULL REFERENCES users(phone),
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS otps (
      phone      TEXT PRIMARY KEY,
      code_hash  TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts   INTEGER NOT NULL DEFAULT 0,
      sent_at    INTEGER NOT NULL
    );

    -- One row per time someone has an item. ended_at IS NULL means it's out right now.
    -- end_reason: returned | handoff | forgot | timeout | admin
    CREATE TABLE IF NOT EXISTS rentals (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id    TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      phone      TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at   INTEGER,
      end_reason TEXT
    );

    -- The database itself guarantees an item can't be signed in to two people at once,
    -- even if two phones tap at the exact same moment.
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_rental_per_item
      ON rentals(item_id) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS rentals_phone ON rentals(phone, ended_at);
  `);

  // Added after the first version: a picture for each item (a URL path such as
  // /demo/camera.png or /images/<file>). Add the column to older databases.
  const cols = db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);
  if (!cols.includes('image')) db.exec('ALTER TABLE items ADD COLUMN image TEXT');

  return db;
}

module.exports = { openDb };
