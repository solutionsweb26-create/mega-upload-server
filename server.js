// server.js
//
// Flow for every upload:
//   1. Frontend POSTs the file (multipart/form-data) to /api/upload
//   2. multer saves it briefly to ./temp on this server's disk
//   3. We stream that temp file up to your MEGA account with megajs
//   4. We ask MEGA for the public download link of the uploaded file
//   5. We save { link, title, ... } to db.js (swap for a real DB anytime)
//   6. We delete the temp file from this server — MEGA is the only
//      place the actual file content lives after that.
//
// Nothing about the file itself is ever written to your app's database —
// only the public MEGA link is, which is exactly what you asked for.

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { Storage } = require('megajs');
const db = require('./db');

const PORT = process.env.PORT || 4000;
const MAX_FILE_MB = Number(process.env.MAX_FILE_MB || 50);
const ALLOWED_ORIGIN = (process.env.ALLOWED_ORIGIN || '*')
  .split(',')
  .map((s) => s.trim());

const TEMP_DIR = path.join(__dirname, 'temp');
if (!fs.existsSync(TEMP_DIR)) fs.mkdirSync(TEMP_DIR, { recursive: true });

/* ------------------------------------------------------------------ */
/* MEGA connection — logged in once, reused for every upload           */
/* ------------------------------------------------------------------ */
if (!process.env.MEGA_EMAIL || !process.env.MEGA_PASSWORD) {
  console.error('Missing MEGA_EMAIL / MEGA_PASSWORD in your .env file. See .env.example.');
  process.exit(1);
}

const storage = new Storage({
  email: process.env.MEGA_EMAIL,
  password: process.env.MEGA_PASSWORD,
});

let storageReady = null;
function getStorage() {
  // Cache the "logged in" promise so we only authenticate with MEGA once,
  // not on every single upload request.
  if (!storageReady) {
    storageReady = storage.ready
      .then(() => storage)
      .catch((err) => {
        storageReady = null; // allow retrying on the next request
        throw err;
      });
  }
  return storageReady;
}

/** Streams a local file up to MEGA and resolves with the MEGA File object. */
function uploadToMega(localPath, remoteName, sizeBytes) {
  return new Promise((resolve, reject) => {
    const uploadStream = storage.upload(remoteName, sizeBytes);
    const readStream = fs.createReadStream(localPath);
    readStream.on('error', reject);
    uploadStream.on('error', reject);
    uploadStream.on('complete', (file) => resolve(file));
    readStream.pipe(uploadStream);
  });
}

/** Gets the public download link for a MEGA file (callback-style API, works on all megajs versions). */
function getPublicLink(file) {
  return new Promise((resolve, reject) => {
    file.link((err, url) => (err ? reject(err) : resolve(url)));
  });
}

/* ------------------------------------------------------------------ */
/* Express app                                                         */
/* ------------------------------------------------------------------ */
const app = express();
app.use(
  cors({
    origin: ALLOWED_ORIGIN.includes('*') ? true : ALLOWED_ORIGIN,
  })
);
app.use(express.json());

const upload = multer({
  dest: TEMP_DIR,
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024 },
});

// Health check
app.get('/api/health', (req, res) => res.json({ ok: true }));

// List everything uploaded so far (the frontend can use this instead of
// storing files itself — it only needs the links).
app.get('/api/links', (req, res) => {
  res.json(db.readAll());
});

// The main upload endpoint.
// Expects multipart/form-data with:
//   file      -> the PDF/file itself (required)
//   title     -> a human-readable label, e.g. lesson title (optional)
//   itemId    -> an id from your app to associate the link with a lesson (optional)
app.post('/api/upload', upload.single('file'), async (req, res) => {
  const tempPath = req.file && req.file.path;

  try {
    if (!req.file) {
      return res.status(400).json({ error: 'لم يتم إرسال أي ملف (missing "file" field).' });
    }

    const mega = await getStorage();

    const originalName = req.file.originalname;
    const file = await uploadToMega(tempPath, originalName, req.file.size);
    const link = await getPublicLink(file);

    const record = db.saveRecord({
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      itemId: req.body.itemId || null,
      title: req.body.title || originalName,
      originalName,
      megaLink: link,
      megaNodeId: file.nodeId, // kept so we can delete the MEGA file later if needed
      sizeBytes: req.file.size,
      uploadedAt: new Date().toISOString(),
    });

    return res.json({ success: true, record });
  } catch (err) {
    console.error('Upload failed:', err);
    return res.status(500).json({ error: 'فشل رفع الملف. تحقق من بيانات حساب MEGA وسجلات الخادم.', details: err.message });
  } finally {
    // Always clean up the temp copy, whether the upload succeeded or not.
    if (tempPath && fs.existsSync(tempPath)) {
      fs.unlink(tempPath, (err) => {
        if (err) console.error('Failed to delete temp file:', tempPath, err.message);
      });
    }
  }
});

// Optional: remove a stored link (and best-effort delete the file on MEGA too).
app.delete('/api/links/:id', async (req, res) => {
  const all = db.readAll();
  const record = all.find((r) => r.id === req.params.id);
  if (!record) return res.status(404).json({ error: 'غير موجود' });

  try {
    const mega = await getStorage();
    const megaFile = mega.files[record.megaNodeId];
    if (megaFile) await megaFile.delete(true); // true = permanently, skip trash
  } catch (err) {
    console.error('Could not delete file from MEGA (continuing to remove the link record):', err.message);
  }

  db.deleteRecord(record.id);
  res.json({ success: true });
});

app.listen(PORT, () => {
  console.log(`MEGA upload server running on http://localhost:${PORT}`);
  console.log('Logging into MEGA...');
  getStorage()
    .then(() => console.log('✔ Connected to MEGA successfully.'))
    .catch((err) => console.error('✘ Could not log into MEGA:', err.message));
});
