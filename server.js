const express = require("express");
const cors = require("cors");
const multer = require("multer");
const nodemailer = require("nodemailer");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const { v4: uuidv4 } = require("uuid");

const app = express();
const PORT = process.env.PORT || 3000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_VIDEO_BYTES = 25 * 1024 * 1024;

const DATA_DIR = path.join(__dirname, "data");
const UPLOAD_DIR = path.join(__dirname, "uploads");
const DB_FILE = path.join(DATA_DIR, "db.json");

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.use(cors());
app.use(express.json({ limit: "5mb" }));
app.use("/uploads", express.static(UPLOAD_DIR));
app.use(express.static(path.join(__dirname, "public")));

// Echte E-Mail-Zustellung über SMTP (z. B. Gmail / Brevo / Resend auf Render)
function createMailer() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000,
    auth: {
      user: process.env.SMTP_USER.trim(),
      pass: process.env.SMTP_PASS.replace(/\s+/g, "")
    }
  });
}

async function sendVerificationCode(channel, contact, code) {
  if (channel === "email" && process.env.RESEND_API_KEY) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.RESEND_API_KEY.trim()}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: process.env.RESEND_FROM || "GLØBØGRAM <onboarding@resend.dev>",
        to: [contact],
        subject: "Dein GLØBØGRAM Bestätigungscode",
        html: `<h2>GLØBØGRAM Verifizierung</h2><p>Dein 6-stelliger Bestätigungscode lautet:</p><h1 style="letter-spacing:4px;">${code}</h1><p>Der Code ist 10 Minuten gültig.</p>`
      })
    });
    if (!r.ok) {
      const errTxt = await r.text();
      throw new Error("Resend API Fehler: " + errTxt);
    }
    return { delivered: true, via: "resend-https" };
  }
  if (channel === "email") {
    const transporter = createMailer();
    if (transporter) {
      await transporter.sendMail({
        from: process.env.SMTP_FROM || process.env.SMTP_USER,
        to: contact,
        subject: "Dein GLØBØGRAM Bestätigungscode",
        text: `Dein 6-stelliger GLØBØGRAM-Code lautet: ${code} (10 Minuten gültig).`,
        html: `<h2>GLØBØGRAM Verifizierung</h2><p>Dein Bestätigungscode lautet:</p><h1 style="letter-spacing:4px;">${code}</h1><p>Der Code ist 10 Minuten gültig.</p>`
      });
      return { delivered: true, via: "smtp" };
    }
  }
  // Direkter Twilio SMS-Versand (falls TWILIO_* Env-Vars in Render gesetzt sind)
  if (channel === "phone" && process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM) {
    const sid = process.env.TWILIO_ACCOUNT_SID.trim();
    const auth = Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN.trim()}`).toString("base64");
    const params = new URLSearchParams({ To: contact, From: process.env.TWILIO_FROM.trim(), Body: `Dein GLØBØGRAM Code: ${code}` });
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: { "Authorization": `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString()
    });
    if (!r.ok) throw new Error("Twilio SMS Fehler: " + (await r.text()));
    return { delivered: true, via: "twilio-sms" };
  }
  // Optionaler SMS-Webhook
  if (channel === "phone" && process.env.SMS_WEBHOOK_URL) {
    await fetch(process.env.SMS_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: contact, message: `GLØBØGRAM Code: ${code}` })
    });
    return { delivered: true, via: "sms-webhook" };
  }
  console.log(`[AUTH-CODE] (${channel}) -> ${contact}: ${code}`);
  return { delivered: false, via: "console-log" };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(":")) return false;
  const [salt, key] = stored.split(":");
  const derived = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(Buffer.from(key, "hex"), derived);
}

function loadDb() {
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
      parsed.users = parsed.users || {};
      parsed.sessions = parsed.sessions || {};
      parsed.pendingCodes = parsed.pendingCodes || {};
      parsed.dailyCounts = parsed.dailyCounts || {};
      return parsed;
    } catch (e) {}
  }
  const now = Date.now();
  const initial = {
    dailyCounts: {},
    users: {},
    sessions: {},
    pendingCodes: {},
    profiles: {
      "@orbital_scout": {
        handle: "@orbital_scout", name: "Orbital Scout",
        bio: "🌍 Live-Momente in 16:9 & 9:16 direkt aus dem Orbit · 24h Ephemeral",
        link: "https://globogram.live/@orbital_scout", avatar: "🛰️", avatarImage: null,
        followers: 1248, following: 184, followers: 0
      }
    },
    videos: []
  };
  fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
  return initial;
}

function saveDb(db) { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }

// AUTH: Registrieren (E-Mail oder Mobilnummer + Bestätigungscode)
app.get("/api/health", (req, res) => {
  const mailer = Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  res.json({ ok: true, mailerConfigured: mailer, googleClientId: process.env.GOOGLE_CLIENT_ID ? process.env.GOOGLE_CLIENT_ID.trim() : null });
});

app.post("/api/auth/register", rateLimitAuth, async (req, res) => {
  const { name = "Orbital User", channel = "email", contact = "", password = "" } = req.body;
  const cleanContact = normalizeContact(channel, contact);
  if (!cleanContact) return res.status(400).json({ error: "E-Mail oder Mobilnummer erforderlich" });

  const db = loadDb();
  const handle = "@" + String(name).toLowerCase().replace(/[^a-z0-9]/g, "_").slice(0, 18) || "@user_" + Date.now();
  const code = String(Math.floor(100000 + Math.random() * 900000));

  db.users[cleanContact] = {
    contact: cleanContact,
    channel,
    name: String(name).slice(0, 40),
    handle,
    passwordHash: password ? hashPassword(password) : null,
    verified: false,
    createdAt: Date.now()
  };
  db.pendingCodes[cleanContact] = { code, expiresAt: Date.now() + 10 * 60000 };
  if (!db.profiles[handle]) {
    db.profiles[handle] = { handle, name, bio: "🌍 Neu bei GLØBØGRAM", link: "https://globogram-live.onrender.com/" + handle, avatar: "🛰️", avatarImage: null, followers: 0, following: 0 };
  }
  saveDb(db);

  try {
    const info = await sendVerificationCode(channel, cleanContact, code);
    res.json({ ok: true, contact: cleanContact, delivery: info.via, ...(info.delivered ? {} : { testCode: code }) });
  } catch (err) {
    console.error("SMTP/SMS Fehler:", err.message);
    res.json({ ok: true, contact: cleanContact, delivery: "fallback", testCode: code, warning: err.message });
  }
});

// AUTH: Anmelden (Passwort-Check oder OTP-Code an E-Mail/Mobilnummer)
app.post("/api/auth/login", rateLimitAuth, async (req, res) => {
  const { channel = "email", contact = "", password = "" } = req.body;
  const cleanContact = normalizeContact(channel, contact);
  const db = loadDb();
  const user = db.users[cleanContact];
  if (!user) {
    if (channel === "phone") {
      const handle = "@user_" + cleanContact.slice(-4);
      db.users[cleanContact] = { contact: cleanContact, channel: "phone", name: "Mobile User", handle, passwordHash: null, verified: false, createdAt: Date.now() };
      if (!db.profiles[handle]) db.profiles[handle] = { handle, name: "Mobile User", bio: "🌍 Neu bei GLØBØGRAM", link: "https://globogram-live.onrender.com/" + handle, avatar: "🛰️", avatarImage: null, followers: 0, following: 0 };
    } else {
      return res.status(404).json({ error: "Konto nicht gefunden — bitte zuerst registrieren" });
    }
  }

  if (password && user.passwordHash && verifyPassword(password, user.passwordHash)) {
    const token = crypto.randomBytes(32).toString("hex");
    db.sessions[token] = { contact: cleanContact, handle: user.handle, createdAt: Date.now() };
    saveDb(db);
    return res.json({ ok: true, token, user: { handle: user.handle, name: user.name, contact: cleanContact } });
  }

  const code = String(Math.floor(100000 + Math.random() * 900000));
  db.pendingCodes[cleanContact] = { code, expiresAt: Date.now() + 10 * 60000 };
  saveDb(db);
  const info = await sendVerificationCode(channel, cleanContact, code);
  res.json({ ok: true, requiresCode: true, delivery: info.via, ...(info.delivered ? {} : { testCode: code }) });
});

// AUTH: 6-stelligen Code prüfen & Session-Token ausgeben
app.post("/api/auth/verify", (req, res) => {
  const { contact = "", code = "" } = req.body;
  const cleanContact = normalizeContact(channel, contact);
  const db = loadDb();
  const pending = db.pendingCodes[cleanContact];
  if (!pending || pending.expiresAt < Date.now() || pending.code !== String(code).trim()) {
    return res.status(400).json({ error: "Ungültiger oder abgelaufener Code" });
  }
  const user = db.users[cleanContact];
  if (user) user.verified = true;
  delete db.pendingCodes[cleanContact];

  const token = crypto.randomBytes(32).toString("hex");
  db.sessions[token] = { contact: cleanContact, handle: user ? user.handle : "@orbital_scout", createdAt: Date.now() };
  saveDb(db);
  res.json({ ok: true, token, user: { handle: user ? user.handle : "@orbital_scout", name: user ? user.name : "User", contact: cleanContact } });
});

// AUTH: Abmelden
app.post("/api/auth/google", rateLimitAuth, async (req, res) => {
  const { idToken = "" } = req.body || {};
  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(503).json({ error: "GOOGLE_CLIENT_ID ist auf dem Server noch nicht gesetzt" });
  }
  if (!idToken) return res.status(400).json({ error: "Google Token fehlt" });
  try {
    const gRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
    if (!gRes.ok) return res.status(401).json({ error: "Ungültiges Google-Token" });
    const gData = await gRes.json();
    if (gData.aud !== process.env.GOOGLE_CLIENT_ID.trim()) {
      return res.status(401).json({ error: "Google Client-ID stimmt nicht überein" });
    }
    const email = String(gData.email || "").toLowerCase();
    if (!email) return res.status(400).json({ error: "Keine Google-E-Mail erhalten" });

    const db = loadDb();
    let user = db.users[email];
    if (!user) {
      const name = String(gData.name || email.split("@")[0]).slice(0, 40);
      const handle = "@" + name.toLowerCase().replace(/[^a-z0-9]/g, "_").slice(0, 18) || "@user_" + Date.now();
      user = { contact: email, channel: "google", name, handle, passwordHash: null, verified: true, createdAt: Date.now() };
      db.users[email] = user;
      if (!db.profiles[handle]) {
        db.profiles[handle] = {
          handle, name, bio: "🌍 Neu bei GLØBØGRAM",
          link: "https://globogram-live.onrender.com/" + handle,
          avatar: "🛰️", avatarImage: gData.picture || null, followers: 0, following: 0
        };
      }
    }
    const token = crypto.randomBytes(32).toString("hex");
    db.sessions[token] = { contact: email, handle: user.handle, createdAt: Date.now() };
    saveDb(db);
    res.json({ ok: true, token, user: { handle: user.handle, name: user.name, contact: email, picture: gData.picture || null } });
  } catch (e) {
    res.status(500).json({ error: "Google-Anmeldung fehlgeschlagen" });
  }
});

app.post("/api/auth/logout", (req, res) => {
  const token = (req.headers.authorization || "").replace("Bearer ", "").trim();
  const db = loadDb();
  if (token && db.sessions[token]) {
    delete db.sessions[token];
    saveDb(db);
  }
  res.json({ ok: true });
});

function applyPrivacyJitter(lat, lng) {
  const distMeters = 10 + Math.random() * 10;
  const angle = Math.random() * Math.PI * 2;
  const dLat = (distMeters * Math.cos(angle)) / 111320;
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const dLng = (distMeters * Math.sin(angle)) / (111320 * cosLat);
  return { lat: Number((lat + dLat).toFixed(5)), lng: Number((lng + dLng).toFixed(5)), offsetM: Math.round(distMeters) };
}

function pruneExpiredPublicVideos() {
  const db = loadDb();
  const now = Date.now();
  let changed = false;
  db.videos.forEach(v => {
    if (v.isPublic && now >= v.expiresAt) { v.isPublic = false; changed = true; }
  });
  if (changed) saveDb(db);
}
setInterval(pruneExpiredPublicVideos, 60000);

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => cb(null, `${uuidv4()}${path.extname(file.originalname) || ".webm"}`)
});
const upload = multer({ storage, limits: { fileSize: MAX_VIDEO_BYTES } });

app.get("/api/globe/videos", (req, res) => {
  pruneExpiredPublicVideos();
  const db = loadDb();
  const now = Date.now();
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || "50", 10)));
  const offset = Math.max(0, parseInt(req.query.offset || "0", 10));
  const allActive = db.videos.filter(v => v.isPublic && v.expiresAt > now && v.videoUrl);
  const paged = allActive.slice(offset, offset + limit);
  res.json({ totalCount: allActive.length, count: paged.length, videos: paged });
});

app.get("/api/pulse/top-views", (req, res) => {
  pruneExpiredPublicVideos();
  const db = loadDb();
  const now = Date.now();
  const ranked = db.videos.filter(v => v.isPublic && v.expiresAt > now && v.videoUrl).sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 20);
  res.json({ videos: ranked });
});

// Sicherheits- & Moderations-Helfer
const authRateMap = new Map();
function rateLimitAuth(req, res, next) {
  const ip = req.ip || "unknown";
  const now = Date.now();
  const entry = authRateMap.get(ip) || { count: 0, resetAt: now + 10 * 60000 };
  if (now > entry.resetAt) { entry.count = 0; entry.resetAt = now + 10 * 60000; }
  entry.count += 1;
  authRateMap.set(ip, entry);
  if (entry.count > 10) return res.status(429).json({ error: "Zu viele Versuche — bitte 10 Minuten warten" });
  next();
}

function requireAuth(req, res, next) {
  const token = (req.headers.authorization || "").replace("Bearer ", "").trim();
  if (!token) return res.status(401).json({ error: "Anmeldung erforderlich" });
  const db = loadDb();
  const sess = db.sessions[token];
  if (!sess) return res.status(401).json({ error: "Ungültige oder abgelaufene Sitzung" });
  req.auth = sess;
  next();
}

const BLOCKED_TERMS = ["porn", "nude", "naked", "xxx", "sex", "nackt", "porno", "vodka", "whiskey", "alkohol", "alcohol", "beer", "bier", "schnaps"];
function containsBlockedText(str) {
  const low = String(str || "").toLowerCase();
  return BLOCKED_TERMS.some(w => new RegExp(`\\b${w}\\b`, "i").test(low));
}

async function moderateFrameWithSightengine(thumbnailBase64) {
  if (!process.env.SIGHTENGINE_USER || !process.env.SIGHTENGINE_SECRET || !thumbnailBase64) {
    return { allowed: true };
  }
  try {
    const cleanB64 = thumbnailBase64.replace(/^data:image\/\w+;base64,/, "");
    const buf = Buffer.from(cleanB64, "base64");
    const fd = new FormData();
    fd.append("media", new Blob([buf], { type: "image/jpeg" }), "frame.jpg");
    fd.append("models", "nudity-2.1,alcohol,wad");
    fd.append("api_user", process.env.SIGHTENGINE_USER.trim());
    fd.append("api_secret", process.env.SIGHTENGINE_SECRET.trim());

    const r = await fetch("https://api.sightengine.com/1.0/check.json", { method: "POST", body: fd });
    if (!r.ok) return { allowed: true };
    const data = await r.json();
    const nudity = data.nudity || {};
    const sexualScore = Math.max(nudity.sexual_activity || 0, nudity.sexual_display || 0, nudity.erotica || 0);
    const alcoholScore = data.alcohol || 0;
    const weaponScore = data.weapon || 0;
    if (sexualScore > 0.65 || alcoholScore > 0.7 || weaponScore > 0.75) {
      return { allowed: false, reason: "Inhalt blockiert (Nacktheit, sexuelle Inhalte oder Alkohol erkannt)" };
    }
  } catch (e) {
    console.error("Moderation check warning:", e.message);
  }
  return { allowed: true };
}

function getFollowerTierServer(followers) {
  if (followers >= 5000) return { level: 4, maxRecSec: 300, dailyLimit: 50, canPhoto: true, liveMinutes: 60, canDownload: true, verified: true };
  if (followers >= 1000) return { level: 3, maxRecSec: 180, dailyLimit: 20, canPhoto: true, liveMinutes: 30, canDownload: false, verified: false };
  if (followers >= 500) return { level: 2, maxRecSec: 15, dailyLimit: 10, canPhoto: true, liveMinutes: 0, canDownload: false, verified: false };
  return { level: 1, maxRecSec: 15, dailyLimit: 3, canPhoto: false, liveMinutes: 0, canDownload: false, verified: false };
}

function normalizeContact(channel, contact) {
  const raw = String(contact || "").trim();
  if (channel === "phone") return raw.replace(/[\s()-]/g, "");
  return raw.toLowerCase();
}

app.post("/api/videos", upload.single("video"), async (req, res) => {
  const { handle = "@orbital_scout", ratio = "16:9", category = "Allgemein", mediaType = "video", meetingTitle = "", text = "", thumbnail = "", lat, lng, city = "Mein Standort", country = "Live" } = req.body;
  if (containsBlockedText(text) || containsBlockedText(meetingTitle)) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return res.status(403).json({ error: "Beschreibung verstößt gegen unsere Richtlinien" });
  }
  const mod = await moderateFrameWithSightengine(thumbnail);
  if (!mod.allowed) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return res.status(403).json({ error: mod.reason });
  }
  if (!["16:9", "9:16"].includes(ratio)) return res.status(400).json({ error: "Nur 16:9 oder 9:16 erlaubt" });
  const numLat = parseFloat(lat), numLng = parseFloat(lng);
  if (Number.isNaN(numLat) || Number.isNaN(numLng)) return res.status(400).json({ error: "Gültiger Standort erforderlich" });

  const db = loadDb();
  const prof = db.profiles[handle] || { followers: 0 };
  const tier = getFollowerTierServer(prof.followers || 0);
  const todayKey = `${handle}|${new Date().toISOString().slice(0, 10)}`;
  db.dailyCounts = db.dailyCounts || {};
  const todayCount = db.dailyCounts[todayKey] || 0;
  if (todayCount >= tier.dailyLimit) {
    return res.status(429).json({ error: `Tageslimit erreicht (${tier.dailyLimit}/Tag für deine Follower-Stufe)` });
  }
  if (mediaType === "photo" && !tier.canPhoto) {
    return res.status(403).json({ error: "Fotos teilen erst ab 500 Follower freigeschaltet" });
  }
  if (mediaType === "live" && tier.liveMinutes === 0) {
    return res.status(403).json({ error: "Live-Videos mit Meeting erst ab 1.000 Follower freigeschaltet" });
  }

  const jitter = applyPrivacyJitter(numLat, numLng);
  const now = Date.now();
  const newVideo = {
    id: `vid-${uuidv4()}`, city, country, handle, ratio, category: String(category).slice(0, 24),
    mediaType, meetingTitle: String(meetingTitle).slice(0, 60),
    lat: jitter.lat, lng: jitter.lng, offsetM: jitter.offsetM,
    text: String(text).slice(0, 160), views: 1, likes: 0, likedBy: [], comments: [], createdAt: now, expiresAt: now + DAY_MS,
    isPublic: true, videoUrl: req.file ? `/uploads/${req.file.filename}` : null
  };
  db.videos.unshift(newVideo);
  
  saveDb(db);
  res.status(201).json({ video: newVideo });
});

app.post("/api/videos/:id/view", (req, res) => {
  const db = loadDb();
  const v = db.videos.find(x => x.id === req.params.id);
  if (!v) return res.status(404).json({ error: "Nicht gefunden" });
  v.views = (v.views || 0) + 1; saveDb(db); res.json({ views: v.views });
});

app.post("/api/videos/:id/like", (req, res) => {
  const db = loadDb();
  const v = db.videos.find(x => x.id === req.params.id);
  if (!v) return res.status(404).json({ error: "Nicht gefunden" });
  const actor = String((req.body && req.body.user) || req.ip || "guest").trim();
  v.likedBy = Array.isArray(v.likedBy) ? v.likedBy : [];
  const idx = v.likedBy.indexOf(actor);
  let liked = false;
  if (idx === -1) {
    v.likedBy.push(actor);
    liked = true;
  } else {
    v.likedBy.splice(idx, 1);
    liked = false;
  }
  v.likes = v.likedBy.length;
  saveDb(db);
  res.json({ likes: v.likes, liked });
});

app.post("/api/videos/:id/comments", (req, res) => {
  const db = loadDb();
  const v = db.videos.find(x => x.id === req.params.id);
  if (!v) return res.status(404).json({ error: "Nicht gefunden" });
  const { user = "@orbital_scout", text = "" } = req.body;
  if (!text.trim()) return res.status(400).json({ error: "Leerer Kommentar" });
  if (containsBlockedText(text)) return res.status(403).json({ error: "Kommentar blockiert" });
  v.comments = v.comments || [];
  v.comments.push({ user, text: text.trim().slice(0, 120), createdAt: Date.now() });
  saveDb(db); res.json({ comments: v.comments });
});

app.get("/api/profile/:handle/archive", (req, res) => {
  pruneExpiredPublicVideos();
  const db = loadDb();
  res.json({ archive: db.videos.filter(v => v.handle === req.params.handle) });
});

app.post("/api/videos/:id/report", (req, res) => {
  const db = loadDb();
  const v = db.videos.find(x => x.id === req.params.id);
  if (!v) return res.status(404).json({ error: "Nicht gefunden" });
  const actor = String((req.body && req.body.user) || req.ip || "guest").trim();
  v.reportedBy = Array.isArray(v.reportedBy) ? v.reportedBy : [];
  if (!v.reportedBy.includes(actor)) v.reportedBy.push(actor);
  v.reports = v.reportedBy.length;
  if (v.reports >= 3) v.isPublic = false;
  saveDb(db);
  res.json({ ok: true, reports: v.reports, hidden: !v.isPublic });
});

app.delete("/api/videos/:id", requireAuth, (req, res) => {
  const db = loadDb();
  const idx = db.videos.findIndex(v => v.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: "Nicht gefunden" });
  if (db.videos[idx].handle !== req.auth.handle) return res.status(403).json({ error: "Nur eigene Videos löschbar" });
  const [removed] = db.videos.splice(idx, 1);
  if (removed.videoUrl) {
    const fPath = path.join(__dirname, removed.videoUrl);
    if (fs.existsSync(fPath)) fs.unlinkSync(fPath);
  }
  saveDb(db); res.json({ deleted: removed.id });
});

app.get("/api/profile/:handle", (req, res) => {
  const db = loadDb();
  const prof = db.profiles[req.params.handle];
  if (!prof) return res.status(404).json({ error: "Profil nicht gefunden" });
  res.json({ profile: prof });
});

app.put("/api/profile/:handle", requireAuth, (req, res) => {
  if (req.params.handle !== req.auth.handle) return res.status(403).json({ error: "Nur eigenes Profil bearbeitbar" });
  const db = loadDb();
  const prof = db.profiles[req.params.handle] || { handle: req.params.handle, followers: 0, following: 0 };
  const { name, bio, link, avatar, avatarImage } = req.body;
  if (typeof name === "string") prof.name = name.slice(0, 40);
  if (typeof bio === "string") prof.bio = bio.slice(0, 160);
  if (typeof link === "string") prof.link = link.slice(0, 100);
  if (typeof avatar === "string") prof.avatar = avatar;
  if (avatarImage !== undefined) prof.avatarImage = avatarImage;
  db.profiles[req.params.handle] = prof;
  saveDb(db); res.json({ profile: prof });
});

// Google Play Pflicht: Datenschutzerklärung & Konto-Löschung
app.get("/privacy", (req, res) => {
  res.type("html").send(`<!DOCTYPE html><html lang="de"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GLØBØGRAM Datenschutz</title><style>body{font-family:sans-serif;max-width:680px;margin:40px auto;padding:0 16px;background:#030508;color:#f8fafc;line-height:1.6}h1{color:#38bdf8}</style></head><body><h1>GLØBØGRAM Datenschutzerklärung</h1><p><strong>Kamera & Mikrofon:</strong> Werden ausschließlich für direkte Live-Videoaufnahmen (max. 15 Sek.) genutzt.</p><p><strong>Standort (Datenschutz-Versatz):</strong> Es wird automatisch ein zufälliger 10–20-Meter-Schutzversatz berechnet; exakte GPS-Koordinaten werden nicht öffentlich gespeichert.</p><p><strong>24h-Löschung:</strong> Öffentliche Videos werden nach 24 Stunden vom Globus entfernt und bleiben nur im privaten Profil-Archiv sichtbar, bis du sie löschst.</p></body></html>`);
});

app.delete("/api/auth/account", (req, res) => {
  const token = (req.headers.authorization || "").replace("Bearer ", "").trim();
  const db = loadDb();
  const sess = db.sessions[token];
  if (!sess) return res.status(401).json({ error: "Nicht angemeldet" });
  delete db.users[sess.contact];
  delete db.profiles[sess.handle];
  db.videos = db.videos.filter(v => v.handle !== sess.handle);
  delete db.sessions[token];
  saveDb(db);
  res.json({ deletedAccount: true });
});

app.get("/v/:id", (req, res) => {
  const db = loadDb();
  const v = db.videos.find(x => x.id === req.params.id);
  if (!v) return res.status(404).send("Video nicht gefunden oder abgelaufen");
  const baseUrl = `${req.protocol}://${req.get("host")}`;
  const videoAbs = v.videoUrl ? `${baseUrl}${v.videoUrl}` : "";
  res.type("html").send(`<!DOCTYPE html><html lang="de"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>GLØBØGRAM · ${v.city}</title>
  <meta property="og:type" content="video.other" />
  <meta property="og:title" content="GLØBØGRAM 24H LIVE · ${v.city}" />
  <meta property="og:description" content="${(v.text || "").replace(/"/g, "&quot;")}" />
  ${videoAbs ? `<meta property="og:video" content="${videoAbs}" /><meta property="og:video:secure_url" content="${videoAbs}" /><meta property="og:video:type" content="video/mp4" />` : ""}
  <meta name="twitter:card" content="player" />
  <meta name="twitter:title" content="GLØBØGRAM 24H LIVE · ${v.city}" />
  <meta name="twitter:description" content="${(v.text || "").replace(/"/g, "&quot;")}" />
  ${videoAbs ? `<meta name="twitter:player" content="${baseUrl}/v/${v.id}" /><meta name="twitter:player:width" content="720" /><meta name="twitter:player:height" content="1280" />` : ""}
  <style>body{margin:0;background:#030508;color:#f8fafc;font-family:sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;padding:16px;text-align:center}video{max-width:100%;max-height:72vh;border-radius:16px;background:#000}a{margin-top:14px;color:#38bdf8;font-weight:700;text-decoration:none}</style>
  </head><body><h2>GLØBØGRAM · ${v.city}</h2><p>${v.text || ""}</p>${videoAbs ? `<video src="${videoAbs}" controls autoplay playsinline loop></video>` : ""}<a href="/">Zurück zum 3D-Globus ›</a></body></html>`);
});

app.listen(PORT, () => console.log(`GLØBØGRAM Backend läuft auf http://localhost:${PORT}`));
