// db.js
//
// Minimal file-based "database" so the server has somewhere to persist
// the MEGA links without needing a full database server.
//
// This is fine for getting things working quickly, but it has the same
// limitation as localStorage did in the front-end: it only lives on
// this one server's disk. If you later connect a real database
// (Firebase Firestore, MongoDB, Postgres...), replace the three
// functions below (readAll / saveRecord / deleteRecord) with calls to
// that database — nothing else in server.js needs to change.

const fs = require('fs');
const path = require('path');

const DB_FILE = path.join(__dirname, 'links-db.json');

function readAll() {
  if (!fs.existsSync(DB_FILE)) return [];
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    return raw.trim() ? JSON.parse(raw) : [];
  } catch (err) {
    console.error('Failed to read links-db.json, starting fresh:', err.message);
    return [];
  }
}

function writeAll(records) {
  fs.writeFileSync(DB_FILE, JSON.stringify(records, null, 2), 'utf-8');
}

/**
 * Save a new uploaded-file record.
 * record shape: { id, itemId, title, originalName, megaLink, sizeBytes, uploadedAt }
 */
function saveRecord(record) {
  const all = readAll();
  all.push(record);
  writeAll(all);
  return record;
}

function deleteRecord(id) {
  const all = readAll();
  const next = all.filter((r) => r.id !== id);
  writeAll(next);
  return next.length !== all.length;
}

module.exports = { readAll, saveRecord, deleteRecord };
