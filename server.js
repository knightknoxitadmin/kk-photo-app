/**
 * Party Photo Booth - server
 * --------------------------------
 * One small Express service that:
 *   - serves the mobile photobooth UI (public/)
 *   - serves the live gallery wall (public/gallery.html)
 *   - serves the company branding (branding/) + config
 *   - receives captured photos and stores them on disk (a Railway volume in prod)
 *   - streams new-photo events to the gallery in real time via SSE
 *
 * Keep deps minimal (express only) so it boots fast on Railway.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

// Where uploaded photos live. On Railway, mount a volume and point UPLOADS_DIR at it
// (e.g. UPLOADS_DIR=/data) so photos survive redeploys.
const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(__dirname, 'uploads');
const BRANDING_DIR = path.join(__dirname, 'branding');
const PUBLIC_DIR = path.join(__dirname, 'public');

// Make sure the uploads dir exists.
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// ---- Folders (one per event) -----------------------------------------------
// Photos live in UPLOADS_DIR/<folder-slug>/. _folders.json remembers the folder
// names and which one is "live" (where new booth photos are saved).
const FOLDERS_FILE = path.join(UPLOADS_DIR, '_folders.json');
const DEFAULT_FOLDERS = {
  active: 'christmas-do-2026',
  folders: [
    { slug: 'christmas-do-2026', name: 'Christmas Do 2026', created: Date.now() },
    { slug: 'summer-social-2026', name: 'Summer Social 2026', created: Date.now() - 1 }
  ]
};
const IMG_RE = /\.(jpe?g|png)$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,60}$/;

function slugify(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function loadFolders() {
  try {
    const data = JSON.parse(fs.readFileSync(FOLDERS_FILE, 'utf8'));
    if (data && Array.isArray(data.folders) && data.folders.length) return data;
  } catch {}
  return null;
}

function saveFolders(data) {
  const tmp = FOLDERS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, FOLDERS_FILE);
}

// First run with folders: create them and move any loose photos (from before
// folders existed — the Summer Social) into "Summer Social 2026". Nothing is deleted.
function initFolders() {
  let data = loadFolders();
  if (!data) {
    data = JSON.parse(JSON.stringify(DEFAULT_FOLDERS));
    saveFolders(data);
  }
  for (const f of data.folders) fs.mkdirSync(path.join(UPLOADS_DIR, f.slug), { recursive: true });
  const loose = fs.readdirSync(UPLOADS_DIR).filter((f) => IMG_RE.test(f));
  if (loose.length) {
    const target = data.folders.find((f) => f.slug === 'summer-social-2026') ? 'summer-social-2026' : data.active;
    for (const f of loose) {
      const from = path.join(UPLOADS_DIR, f);
      const to = path.join(UPLOADS_DIR, target, f);
      const { mtime } = fs.statSync(from);
      fs.renameSync(from, to);
      fs.utimesSync(to, mtime, mtime); // keep original date order
    }
    console.log(`Moved ${loose.length} existing photos into folder "${target}"`);
  }
  return data;
}
let folders = initFolders();

function folderExists(slug) {
  return folders.folders.some((f) => f.slug === slug);
}

// ---- Admin login ---------------------------------------------------------
// Set ADMIN_PASSWORD in Railway. Login gives a signed cookie valid for 12 hours.
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = crypto
  .createHash('sha256')
  .update('kk-photo-admin:' + ADMIN_PASSWORD)
  .digest();
const SESSION_HOURS = 12;

function signSession(exp) {
  return exp + '.' + crypto.createHmac('sha256', SESSION_SECRET).update(String(exp)).digest('hex');
}
function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return '';
}
function isAdmin(req) {
  if (!ADMIN_PASSWORD) return false;
  const token = readCookie(req, 'kk_admin');
  const [exp] = token.split('.');
  if (!exp || Number(exp) < Date.now()) return false;
  const expected = signSession(exp);
  return token.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}
function requireAdmin(req, res, next) {
  if (isAdmin(req)) return next();
  res.status(401).json({ error: 'Admin login required' });
}

// Simple brute-force protection: 10 wrong passwords per IP per 15 minutes.
const loginAttempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip) || { count: 0, reset: now + 15 * 60 * 1000 };
  if (now > rec.reset) { rec.count = 0; rec.reset = now + 15 * 60 * 1000; }
  loginAttempts.set(ip, rec);
  return rec;
}

// Captured photos are sent as base64 data URLs, so allow a generous JSON body.
app.use(express.json({ limit: '20mb' }));
app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

// ---- Master on/off switch ------------------------------------------------
// When switched off, guests can't open the booth, gallery or slideshow, upload,
// or load photos — they get the "closed" page. Logged-in admins still see everything.
function siteEnabled() { return folders.siteEnabled !== false; }
const ALWAYS_OPEN = [
  /^\/admin(\.html)?$/, /^\/api\/admin\//, /^\/api\/site$/, /^\/api\/branding$/,
  /^\/css\//, /^\/branding\//, /^\/healthz$/, /^\/closed\.html$/
];
app.use((req, res, next) => {
  if (siteEnabled() || isAdmin(req) || ALWAYS_OPEN.some((re) => re.test(req.path))) return next();
  res.setHeader('Cache-Control', 'no-store');
  if (req.path.startsWith('/api/')) return res.status(503).json({ error: 'The photo booth is switched off', off: true });
  if (req.path.startsWith('/uploads/') || req.path.startsWith('/js/')) return res.status(503).end();
  res.status(503).sendFile(path.join(PUBLIC_DIR, 'closed.html'));
});

// ---- Static assets -------------------------------------------------------
// Pages, scripts and styles must always be re-checked, otherwise phones (iPhone Safari
// especially) keep running an old copy after an update.
const noCache = (res) => res.setHeader('Cache-Control', 'no-cache');
app.use(express.static(PUBLIC_DIR, {
  setHeaders(res, file) { if (/\.(html|js|css)$/.test(file)) noCache(res); }
}));
app.use('/branding', express.static(BRANDING_DIR));
app.use('/uploads', (req, res, next) => (req.path.startsWith('/_') ? res.status(404).end() : next()),
  express.static(UPLOADS_DIR, { dotfiles: 'deny', setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

// ---- Branding config -----------------------------------------------------
// Read fresh each request so you can tweak branding/config.json without a restart.
function loadBranding() {
  try {
    const raw = fs.readFileSync(path.join(BRANDING_DIR, 'config.json'), 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.warn('Could not read branding/config.json, using defaults:', err.message);
    return {
      eventTitle: 'Knight Knox',
      eventSubtitle: 'Capture the moment',
      logo: 'logo.svg',
      photoLogo: 'logo-grey.svg',
      frame: 'frame.svg',
      colors: {
        primary: '#1d33ff',
        secondary: '#45b6a7',
        background: '#1b252f',
        text: '#ffffff',
        accent: '#45b6a7'
      },
      watermarkText: '',
      filters: ['none', 'bw', 'sepia', 'vivid', 'vintage', 'cool', 'warm', 'noir']
    };
  }
}

app.get('/api/branding', (req, res) => {
  res.json(loadBranding());
});

// ---- Live gallery stream (Server-Sent Events) ----------------------------
const clients = new Set();

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    res.write(payload);
  }
}

app.get('/api/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive'
  });
  res.write('retry: 3000\n\n');
  res.isAdmin = isAdmin(req);
  clients.add(res);

  // Heartbeat so proxies don't drop the idle connection.
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);

  req.on('close', () => {
    clearInterval(ping);
    clients.delete(res);
  });
});

// ---- Admin endpoints ----------------------------------------------------
app.post('/api/admin/login', (req, res) => {
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'Admin password not configured' });
  const ip = (req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
  const rec = tooManyAttempts(ip);
  if (rec.count >= 10) return res.status(429).json({ error: 'Too many attempts, try again in 15 minutes' });
  const given = String((req.body && req.body.password) || '');
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    rec.count += 1;
    return res.status(401).json({ error: 'Wrong password' });
  }
  rec.count = 0;
  const exp = Date.now() + SESSION_HOURS * 3600 * 1000;
  res.setHeader('Set-Cookie',
    `kk_admin=${encodeURIComponent(signSession(exp))}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}`);
  res.json({ ok: true });
});

app.post('/api/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'kk_admin=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/admin/me', (req, res) => res.json({ admin: isAdmin(req) }));

app.get('/api/site', (req, res) => res.json({ enabled: siteEnabled() }));

// Master switch (admin). Body: { enabled: true|false }
app.put('/api/site', requireAdmin, (req, res) => {
  const enabled = !!(req.body && req.body.enabled);
  folders.siteEnabled = enabled;
  saveFolders(folders);
  broadcast('site', { enabled });
  if (!enabled) {
    // cut off every guest's live connection straight away
    for (const c of clients) if (!c.isAdmin) { try { c.end(); } catch {} clients.delete(c); }
  }
  console.log(`Site switched ${enabled ? 'ON' : 'OFF'}`);
  res.json({ ok: true, enabled });
});

// ---- Folders --------------------------------------------------------------
function countIn(slug) {
  try { return fs.readdirSync(path.join(UPLOADS_DIR, slug)).filter((f) => IMG_RE.test(f)).length; }
  catch { return 0; }
}

app.get('/api/folders', (req, res) => {
  res.json({
    active: folders.active,
    folders: folders.folders
      .slice()
      .sort((a, b) => b.created - a.created)
      .map((f) => ({ slug: f.slug, name: f.name, count: countIn(f.slug) }))
  });
});

// Create a folder (admin). Body: { name, makeActive? }
app.post('/api/folders', requireAdmin, (req, res) => {
  const name = String((req.body && req.body.name) || '').trim().slice(0, 60);
  const slug = slugify(name);
  if (!name || !SLUG_RE.test(slug)) return res.status(400).json({ error: 'Enter a folder name' });
  if (folderExists(slug)) return res.status(409).json({ error: 'A folder with that name already exists' });
  folders.folders.push({ slug, name, created: Date.now() });
  if (req.body && req.body.makeActive) folders.active = slug;
  fs.mkdirSync(path.join(UPLOADS_DIR, slug), { recursive: true });
  saveFolders(folders);
  broadcast('folders', { active: folders.active });
  res.status(201).json({ slug, name });
});

// Choose which folder new booth photos go into (admin).
app.put('/api/folders/active', requireAdmin, (req, res) => {
  const slug = String((req.body && req.body.slug) || '');
  if (!folderExists(slug)) return res.status(404).json({ error: 'Folder not found' });
  folders.active = slug;
  saveFolders(folders);
  broadcast('folders', { active: slug });
  res.json({ ok: true, active: slug });
});

// ---- Photos --------------------------------------------------------------

// List of stored photos in a folder, newest first.
function listPhotos(slug) {
  const dir = path.join(UPLOADS_DIR, slug);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => IMG_RE.test(f))
    .map((f) => {
      const stat = fs.statSync(path.join(dir, f));
      return { id: f, folder: slug, url: `/uploads/${slug}/${f}`, ts: stat.mtimeMs };
    })
    .sort((a, b) => b.ts - a.ts);
}

// GET /api/photos?folder=<slug>  (defaults to the live folder)
app.get('/api/photos', (req, res) => {
  const slug = req.query.folder ? String(req.query.folder) : folders.active;
  if (!folderExists(slug)) return res.status(404).json({ error: 'Folder not found' });
  res.json(listPhotos(slug));
});

// Receive a captured photo into the live folder.
// Body: { image: "data:image/jpeg;base64,...", name?: string }
app.post('/api/photos', (req, res) => {
  const { image, name } = req.body || {};
  if (!image || typeof image !== 'string') {
    return res.status(400).json({ error: 'Missing image' });
  }

  const match = image.match(/^data:image\/(png|jpe?g);base64,(.+)$/);
  if (!match) {
    return res.status(400).json({ error: 'Invalid image data' });
  }

  const ext = match[1] === 'png' ? 'png' : 'jpg';
  const buffer = Buffer.from(match[2], 'base64');

  // Guard against absurd uploads.
  if (buffer.length > 18 * 1024 * 1024) {
    return res.status(413).json({ error: 'Image too large' });
  }

  const slug = folders.active;
  fs.mkdirSync(path.join(UPLOADS_DIR, slug), { recursive: true });
  const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, slug, id), buffer);

  const photo = {
    id,
    folder: slug,
    url: `/uploads/${slug}/${id}`,
    ts: Date.now(),
    name: typeof name === 'string' ? name.slice(0, 40) : ''
  };

  broadcast('photo', photo);
  res.status(201).json(photo);
});

// Delete a photo (admin only).
app.delete('/api/photos/:folder/:id', requireAdmin, (req, res) => {
  const slug = path.basename(req.params.folder);
  const id = path.basename(req.params.id); // prevent path traversal
  if (!folderExists(slug) || !IMG_RE.test(id)) return res.status(404).json({ error: 'Not found' });
  const file = path.join(UPLOADS_DIR, slug, id);
  if (fs.existsSync(file)) {
    fs.unlinkSync(file);
    broadcast('delete', { id, folder: slug });
    return res.json({ ok: true });
  }
  res.status(404).json({ error: 'Not found' });
});

// ---- Routes for the two pages -------------------------------------------
const page = (file) => (req, res) => { noCache(res); res.sendFile(path.join(PUBLIC_DIR, file)); };
app.get('/gallery', page('gallery.html'));
app.get('/slideshow', page('slideshow.html'));
app.get('/admin', page('admin.html'));
app.get('/healthz', (req, res) => res.json({ ok: true }));

const server = app.listen(PORT, () => {
  console.log(`📸 Party Photo Booth running on port ${PORT}`);
  console.log(`   Booth:   /`);
  console.log(`   Gallery: /gallery`);
  console.log(`   Uploads: ${UPLOADS_DIR}`);
});

// Graceful shutdown so redeploys/restarts exit cleanly (no SIGTERM error noise).
// SSE connections are long-lived, so end them first, then close + exit.
function shutdown(signal) {
  console.log(`Received ${signal} — shutting down gracefully`);
  for (const res of clients) { try { res.end(); } catch (e) {} }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
['SIGTERM', 'SIGINT'].forEach((sig) => process.on(sig, () => shutdown(sig)));
