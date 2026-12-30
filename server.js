import crypto from "node:crypto";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildAgentConfig,
  dayKey,
  fmtPhone,
  handleMessage,
  normalizePhone,
  parseHm,
  summarizeCall,
} from "./agent.js";
import { aiConfig, answerWithAi } from "./ai.js";
import {
  accountFromToken,
  changePassword,
  endSession,
  loadAccounts,
  login,
  newAccountStore,
  publicAccount,
  signup,
  tokensForAccount,
  updateProfile,
} from "./accounts.js";
import { createSupabaseStore, supabaseConfig } from "./supabase.js";
import {
  applyRetellEvent,
  connectVoice,
  createRetellClient,
  findAccountByAgentId,
  findAccountByToolSecret,
  publicVoice,
  retellConfig,
  runTool,
  verifyRetellSignature,
} from "./voice.js";
import {
  WEBHOOK_EVENTS,
  addWebhook,
  bookFromApi,
  deliverWebhook,
  emitEvent,
  hashKey,
  newApiKey,
  publicKey,
  publicWebhook,
  upsertContact,
} from "./crm.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3000;
// Optional: set AI_API_KEY to let an AI model answer questions the rules do not cover.
// With no key, the demo stays rule based and makes no network calls.
const AI = aiConfig();
// Optional: set RETELL_API_KEY to turn on real phone calls through Retell AI.
// With no key, the demo stays as it is and no Retell calls are made.
const VOICE = retellConfig();

// Keep the raw body so Retell webhook and tool signatures can be checked.
app.use(
  express.json({
    limit: "1mb",
    verify: (req, res, buf) => {
      req.rawBody = buf.toString("utf8");
    },
  })
);

const AREAS = [
  { code: "201", city: "New Jersey" },
  { code: "212", city: "New York" },
  { code: "415", city: "San Francisco" },
  { code: "512", city: "Austin" },
];
const NUMBER_TAILS = ["0142", "0167", "0183", "0195"];
const DEMO_CALLER = "+1 (201) 555-0188";

// Each visitor gets their own demo, so many people can try the link at the same time.
// State lives in memory only: it resets when the server restarts or the visitor clicks Start again.
const MAX_SESSIONS = 500;
const SESSIONS = new Map();
const SID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
// Accounts live in memory too: email -> account, id -> account, sign-in token -> session.
const ACCOUNTS = newAccountStore();
const MAX_ACCOUNTS = 500;
const AUTH_COOKIE = "rl_auth";
// API key hash -> the demo data that owns it. Keys work while the demo is in memory.
const KEYS = new Map();
const API_RATE = new Map();
const API_LIMIT_PER_MIN = 120;

// Accounts are saved to Supabase when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set.
// With no keys, Ringline stays in memory mode, like the local demo.
const SUPA_CFG = supabaseConfig();
const SUPA = SUPA_CFG ? createSupabaseStore(SUPA_CFG) : null;
let storage = SUPA ? "supabase" : "memory";
let storageNote = "";
const SAVE_QUEUES = new Map();

// Save one account after a change. Saves for the same account run in order, one after another.
// A failed save is logged and shown in /api/health; the page keeps working.
function saveAccountSoon(account) {
  if (!SUPA || !account) return;
  const id = account.id;
  const prev = SAVE_QUEUES.get(id) || Promise.resolve();
  const next = prev.then(async () => {
    try {
      await SUPA.saveAccount(account, tokensForAccount(ACCOUNTS, account));
    } catch (e) {
      console.error("Supabase save failed:", e.message);
    }
  });
  SAVE_QUEUES.set(id, next);
}

// Load saved accounts and tokens at startup, so a restart does not lose them.
async function loadStorage() {
  if (!SUPA) return;
  try {
    const loaded = await SUPA.loadAll();
    const list = loadAccounts(ACCOUNTS, loaded.accounts, loaded.tokens);
    for (const account of list) {
      if (!account.data) account.data = fresh();
      account.data._accountRef = account;
      account.data._sid = `acct-${account.id}`;
      for (const k of account.data.apiKeys || []) KEYS.set(k.hash, account.data);
    }
    storage = "supabase";
    storageNote = "";
    console.log(`Supabase storage ready: ${list.length} accounts loaded.`);
  } catch (e) {
    storage = "memory";
    storageNote = e.message;
    console.error("Supabase storage is not ready; using memory:", e.message);
  }
}

function fresh() {
  return {
    business: null,
    agent: null,
    number: null,
    bookings: [],
    calls: [],
    contacts: [],
    apiKeys: [],
    webhooks: [],
    deliveries: [],
    events: [],
    voice: null,
    seq: { booking: 0, contact: 0, webhook: 0, delivery: 0, event: 0 },
  };
}

function sessionId(req, res) {
  let sid = String(req.get("x-ringline-session") || "");
  if (!SID_RE.test(sid)) {
    const m = /(?:^|;\s*)rl_sid=([a-zA-Z0-9_-]{8,64})/.exec(req.headers.cookie || "");
    sid = m ? m[1] : crypto.randomUUID();
    res.append("Set-Cookie", `rl_sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
  }
  return sid;
}

function authToken(req) {
  const m = /(?:^|;\s*)rl_auth=([0-9a-f]{64})/.exec(req.headers.cookie || "");
  return m ? m[1] : "";
}

function accountFor(req) {
  return accountFromToken(ACCOUNTS, authToken(req));
}

function setAuthCookie(res, token) {
  res.append("Set-Cookie", `${AUTH_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86400}`);
}

function session(req, res) {
  // A signed-in account uses its own data, not the browser's visitor demo.
  const account = accountFor(req);
  if (account) {
    if (!account.data) account.data = fresh();
    account.data._accountRef = account;
    account.data._sid = `acct-${account.id}`;
    return account.data;
  }
  const sid = sessionId(req, res);
  let db = SESSIONS.get(sid);
  if (!db) {
    db = fresh();
    SESSIONS.set(sid, db);
    if (SESSIONS.size > MAX_SESSIONS) SESSIONS.delete(SESSIONS.keys().next().value);
  } else {
    SESSIONS.delete(sid);
    SESSIONS.set(sid, db);
  }
  db._sid = sid;
  return db;
}

// Save a signed-in account after any change, in one place for all routes.
// The account is looked up before the route runs, so sign-out still saves the removed token.
// Sign-up has no account before the route runs; that route sets res.locals.persistAccount.
app.use((req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  if (!SUPA) return next();
  const account = accountFor(req);
  res.on("finish", () => {
    if (res.statusCode >= 400) return;
    const target = res.locals.persistAccount || account;
    if (target) saveAccountSoon(target);
  });
  next();
});

// Send an event to webhooks. The caller does not wait for the delivery.
function emit(db, type, data) {
  emitEvent(db, type, data).catch(() => {});
}

function now() {
  return new Date().toISOString();
}

function numberPool() {
  const pool = [];
  for (const a of AREAS) {
    for (const tail of NUMBER_TAILS) {
      pool.push({ e164: `+1${a.code}555${tail}`, area: a.code, city: a.city });
    }
  }
  return pool;
}

function publicState(db) {
  const d = new Date();
  return {
    demo: true,
    ai: AI ? { enabled: true, model: AI.models[0], models: AI.models } : { enabled: false },
    today: dayKey(d),
    now: d.toISOString(),
    business: db.business,
    agent: db.agent,
    number: db.number,
    areas: AREAS,
    bookings: db.bookings,
    calls: db.calls,
    voice: publicVoice(db, VOICE),
    account: db._accountRef ? publicAccount(db._accountRef) : null,
    api: {
      keys: db.apiKeys.map(publicKey),
      webhooks: db.webhooks.map(publicWebhook),
      deliveries: db.deliveries.slice(0, 25),
      events: WEBHOOK_EVENTS,
    },
  };
}

// "Do you take walk-ins? - Yes." / "Q: ... A: ..." / "Do you ...: Yes."  One per line.
function parseFaqs(text) {
  const out = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let m = /^q:\s*(.+?)\s*[-\u2013]?\s*a:\s*(.+)$/i.exec(line);
    if (m) {
      out.push({ q: m[1].replace(/[-\u2013]\s*$/, "").trim(), a: m[2].trim() });
      continue;
    }
    m = /^(.+?)\s+[-\u2013]\s+(.+)$/.exec(line);
    if (m) {
      out.push({ q: m[1].trim(), a: m[2].trim() });
      continue;
    }
    m = /^(.+?):\s+(.+)$/.exec(line);
    if (m) {
      out.push({ q: m[1].trim(), a: m[2].trim() });
    }
  }
  return out.slice(0, 12);
}

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    storage,
    storageConfigured: !!SUPA,
    storageReady: !storageNote,
    savedAt: SUPA ? SUPA.status().lastOkAt : null,
    storageError: storageNote || (SUPA ? SUPA.status().lastError : null) || null,
    accounts: ACCOUNTS.byId.size,
    voice: VOICE ? "retell" : "demo",
    voiceNumber: VOICE?.fromNumber ? fmtPhone(VOICE.fromNumber) : null,
  });
});

app.get("/api/state", (req, res) => {
  res.json(publicState(session(req, res)));
});

app.post("/api/business", (req, res) => {
  const db = session(req, res);
  const b = req.body || {};

  const name = String(b.name || "").trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: "Add a business name." });

  const openMin = parseHm(b.open);
  const closeMin = parseHm(b.close);
  if (openMin == null || closeMin == null || closeMin <= openMin) {
    return res.status(400).json({ error: "Add opening and closing times, for example 09:00 and 18:00." });
  }

  const days = Array.isArray(b.days)
    ? [...new Set(b.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
    : [];
  if (!days.length) return res.status(400).json({ error: "Pick at least one working day." });

  const services = (Array.isArray(b.services) ? b.services : [])
    .map((s) => ({
      name: String(s?.name || "").trim().slice(0, 40),
      price: Number(s?.price),
      minutes: Number(s?.minutes) || 30,
    }))
    .filter((s) => s.name && Number.isFinite(s.price) && s.price >= 0)
    .map((s) => ({
      ...s,
      price: Math.round(s.price * 100) / 100,
      minutes: Math.min(240, Math.max(5, Math.round(s.minutes))),
    }))
    .slice(0, 8);
  if (!services.length) {
    return res.status(400).json({ error: "Add at least one service with a name and a price." });
  }

  const transferRaw = String(b.transferPhone || "").trim();
  const transferPhone = transferRaw ? normalizePhone(transferRaw) : null;
  if (transferRaw && !transferPhone) {
    return res.status(400).json({ error: "The transfer number is not valid. Use 10 digits, for example 732-555-0120." });
  }

  const business = {
    id: "biz-1",
    name,
    type: String(b.type || "").trim().slice(0, 40),
    address: String(b.address || "").trim().slice(0, 120),
    open: b.open,
    close: b.close,
    days: days.sort(),
    services,
    faqs: parseFaqs(b.faqs),
    transferPhone,
    aiDisclosure: b.aiDisclosure !== false,
    recordingLine: b.recordingLine !== false,
    createdAt: now(),
  };

  // Keep the Retell agent link so Connect updates the same agent instead of making a new one.
  const linkedVoice = db.voice;
  Object.assign(db, fresh());
  db.business = business;
  db.agent = buildAgentConfig(business);
  if (linkedVoice) db.voice = linkedVoice;
  res.status(201).json({ state: publicState(db) });
});

app.get("/api/numbers", (req, res) => {
  const db = session(req, res);
  if (!db.business) return res.status(409).json({ error: "Create the business first." });
  const area = String(req.query.area || "201");
  if (!AREAS.some((a) => a.code === area)) {
    return res.status(400).json({ error: "Pick one of the listed area codes." });
  }
  const numbers = numberPool()
    .filter((n) => n.area === area && (!db.number || n.e164 !== db.number.e164))
    .map((n) => ({ ...n, display: fmtPhone(n.e164) }));
  res.json({ numbers });
});

app.post("/api/numbers/claim", (req, res) => {
  const db = session(req, res);
  if (!db.business) return res.status(409).json({ error: "Create the business first." });
  if (db.number) return res.status(409).json({ error: "This business already has a number." });
  const e164 = String(req.body?.e164 || "");
  const found = numberPool().find((n) => n.e164 === e164);
  if (!found) return res.status(400).json({ error: "Pick one of the numbers from the list." });
  db.number = { ...found, display: fmtPhone(e164), claimedAt: now() };
  res.status(201).json({ state: publicState(db) });
});

app.post("/api/calls", (req, res) => {
  const db = session(req, res);
  if (!db.business) return res.status(409).json({ error: "Create the business first." });
  if (!db.number) return res.status(409).json({ error: "Get a phone number first." });
  if (db.calls.some((c) => c.status === "active")) {
    return res.status(409).json({ error: "A call is already active. End it first." });
  }
  const call = {
    id: `call-${db.calls.length + 1}`,
    businessId: db.business.id,
    to: db.number.display,
    from: DEMO_CALLER,
    status: "active",
    startedAt: now(),
    endedAt: null,
    turns: [{ role: "agent", text: db.agent.greeting, at: now() }],
    toolCalls: [],
    stage: "idle",
    pending: null,
    collected: {},
    booking: null,
    message: null,
    transferred: false,
    summary: "",
  };
  db.calls.unshift(call);
  emit(db, "call.started", { callId: call.id, from: call.from, to: call.to, startedAt: call.startedAt });
  res.status(201).json({ callId: call.id, state: publicState(db) });
});

app.post("/api/calls/:id/messages", async (req, res) => {
  const db = session(req, res);
  const call = db.calls.find((c) => c.id === req.params.id);
  if (!call) return res.status(404).json({ error: "Call not found." });
  if (call.status !== "active") return res.status(409).json({ error: "This call has ended." });
  const text = String(req.body?.text || "").trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: "Type what the caller says." });

  call.turns.push({ role: "caller", text, at: now() });
  const bookingsBefore = db.bookings.length;
  const hadMessage = !!call.message;
  const out = handleMessage(call, text, {
    business: db.business,
    agent: db.agent,
    bookings: db.bookings,
    now: new Date(),
    nextBookingId: () => ++db.seq.booking,
  });
  let reply = out.reply;
  if (out.fallback && AI) {
    // aiTry keeps the result for each model (ok, HTTP 429, timeout…) on the call.
    const diag = [];
    const smart = await answerWithAi({
      prompt: db.agent.prompt,
      call,
      text,
      config: AI,
      diag,
    });
    call.aiTry = diag;
    if (smart) {
      // The AI answered, so the call stays as it was: no message prompt.
      reply = smart;
      call.stage = "idle";
      call.pending = null;
      call.messageReason = null;
    }
  }
  for (const booking of db.bookings.slice(bookingsBefore)) {
    emit(db, "booking.created", { booking, callId: call.id, source: "call" });
  }
  if (call.message && !hadMessage) {
    emit(db, "message.taken", { callId: call.id, message: call.message, at: now() });
  }
  call.toolCalls.push(...out.toolCalls);
  call.turns.push({ role: "agent", text: reply, at: now() });
  res.json({ reply, toolCalls: out.toolCalls, state: publicState(db) });
});

app.post("/api/calls/:id/end", (req, res) => {
  const db = session(req, res);
  const call = db.calls.find((c) => c.id === req.params.id);
  if (!call) return res.status(404).json({ error: "Call not found." });
  if (call.status !== "active") return res.status(409).json({ error: "This call already ended." });
  call.status = "ended";
  call.endedAt = now();
  call.summary = summarizeCall(call);
  call.stage = "idle";
  call.pending = null;
  emit(db, "call.ended", {
    callId: call.id,
    from: call.from,
    to: call.to,
    startedAt: call.startedAt,
    endedAt: call.endedAt,
    summary: call.summary,
    booking: call.booking,
    message: call.message,
    transferred: call.transferred,
  });
  res.json({ state: publicState(db) });
});

app.post("/api/reset", (req, res) => {
  const db = session(req, res);
  for (const k of db.apiKeys) KEYS.delete(k.hash);
  Object.assign(db, fresh());
  res.json({ state: publicState(db) });
});

// ---------- Accounts (sign up, sign in, profile) ----------

function hasDemo(db) {
  return !!(
    db.business ||
    db.number ||
    db.apiKeys.length ||
    db.webhooks.length ||
    db.contacts.length ||
    db.bookings.length ||
    db.calls.length
  );
}

app.get("/api/auth/me", (req, res) => {
  const account = accountFor(req);
  res.json({ account: account ? publicAccount(account) : null });
});

app.post("/api/auth/signup", (req, res) => {
  if (accountFor(req)) {
    return res.status(409).json({ error: "You are already signed in. Sign out first to make a new account." });
  }
  if (ACCOUNTS.byId.size >= MAX_ACCOUNTS) {
    return res.status(409).json({ error: "The demo is full right now. Try again later." });
  }
  // The visitor may have built a demo before signing up. It moves into the new account.
  const anon = session(req, res);
  const out = signup(ACCOUNTS, req.body);
  if (out.error) return res.status(out.status).json({ error: out.error });
  const account = out.account;
  if (hasDemo(anon)) {
    account.data = anon;
    if (SESSIONS.get(anon._sid) === anon) SESSIONS.delete(anon._sid);
  } else {
    account.data = fresh();
  }
  account.data._accountRef = account;
  account.data._sid = `acct-${account.id}`;
  setAuthCookie(res, out.token);
  res.locals.persistAccount = account;
  res.status(201).json({ account: publicAccount(account), state: publicState(account.data) });
});

app.post("/api/auth/login", (req, res) => {
  const out = login(ACCOUNTS, req.body);
  if (out.error) return res.status(out.status).json({ error: out.error });
  const account = out.account;
  if (!account.data) account.data = fresh();
  account.data._accountRef = account;
  account.data._sid = `acct-${account.id}`;
  setAuthCookie(res, out.token);
  res.locals.persistAccount = account;
  res.json({ account: publicAccount(account), state: publicState(account.data) });
});

app.post("/api/auth/logout", (req, res) => {
  const token = authToken(req);
  if (token) endSession(ACCOUNTS, token);
  res.append("Set-Cookie", `${AUTH_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  const db = session(req, res);
  res.json({ state: publicState(db) });
});

app.patch("/api/account/profile", (req, res) => {
  const account = accountFor(req);
  if (!account) return res.status(401).json({ error: "Sign in first." });
  const out = updateProfile(account, req.body);
  if (out.error) return res.status(out.status).json({ error: out.error });
  res.json({ account: publicAccount(account), state: publicState(account.data) });
});

app.post("/api/account/password", (req, res) => {
  const account = accountFor(req);
  if (!account) return res.status(401).json({ error: "Sign in first." });
  const out = changePassword(account, req.body);
  if (out.error) return res.status(out.status).json({ error: out.error });
  res.json({ ok: true });
});

// ---------- API keys and webhooks (set up from the page) ----------

app.get("/api/keys", (req, res) => {
  const db = session(req, res);
  res.json({ keys: db.apiKeys.map(publicKey) });
});

app.post("/api/keys", (req, res) => {
  const db = session(req, res);
  if (db.apiKeys.length >= 5) {
    return res.status(409).json({ error: "You already have 5 API keys. Revoke one first." });
  }
  const { key, record } = newApiKey(req.body?.label);
  db.apiKeys.push(record);
  KEYS.set(record.hash, db);
  res.status(201).json({ key, apiKey: publicKey(record), state: publicState(db) });
});

app.delete("/api/keys/:id", (req, res) => {
  const db = session(req, res);
  const i = db.apiKeys.findIndex((k) => k.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "API key not found." });
  const [record] = db.apiKeys.splice(i, 1);
  KEYS.delete(record.hash);
  res.json({ state: publicState(db) });
});

app.get("/api/webhooks", (req, res) => {
  const db = session(req, res);
  res.json({
    webhooks: db.webhooks.map(publicWebhook),
    deliveries: db.deliveries.slice(0, 50),
    events: WEBHOOK_EVENTS,
  });
});

app.post("/api/webhooks", (req, res) => {
  const db = session(req, res);
  const out = addWebhook(db, req.body);
  if (out.error) return res.status(out.status).json({ error: out.error });
  res.status(201).json({ webhook: publicWebhook(out.webhook), secret: out.webhook.secret, state: publicState(db) });
});

app.delete("/api/webhooks/:id", (req, res) => {
  const db = session(req, res);
  const i = db.webhooks.findIndex((w) => w.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Webhook not found." });
  db.webhooks.splice(i, 1);
  res.json({ state: publicState(db) });
});

app.post("/api/webhooks/:id/test", async (req, res) => {
  const db = session(req, res);
  const webhook = db.webhooks.find((w) => w.id === req.params.id);
  if (!webhook) return res.status(404).json({ error: "Webhook not found." });
  const event = {
    id: `evt-${++db.seq.event}`,
    type: "webhook.test",
    createdAt: now(),
    data: { message: "Test ping from Ringline.", business: db.business?.name || null },
  };
  db.events.push(event);
  const delivery = await deliverWebhook(db, webhook, event);
  res.json({ delivery, state: publicState(db) });
});

// ---------- CRM API (for other apps: key in Authorization: Bearer rl_…) ----------

function apiAuth(req, res, next) {
  const header = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const raw = header || String(req.get("x-api-key") || "").trim();
  if (!raw) {
    return res.status(401).json({ error: "Add an API key: Authorization: Bearer rl_… (create one in the page, under Connect your CRM)." });
  }
  const hash = hashKey(raw);
  const db = KEYS.get(hash) || null;
  const record = db?.apiKeys?.find((k) => k.hash === hash);
  if (!record) return res.status(401).json({ error: "This API key is not valid. Create a new key in the page." });
  const minute = Math.floor(Date.now() / 60000);
  const rate = API_RATE.get(hash);
  if (!rate || rate.minute !== minute) API_RATE.set(hash, { minute, count: 1 });
  else if (++rate.count > API_LIMIT_PER_MIN) {
    res.setHeader("Retry-After", "60");
    return res.status(429).json({ error: "Too many requests. The limit is 120 a minute." });
  }
  record.lastUsedAt = now();
  req.apiDb = db;
  // A CRM write changes the owning account's data. Save it like a page change.
  if (SUPA && db._accountRef && req.method !== "GET" && req.method !== "HEAD") {
    res.on("finish", () => {
      if (res.statusCode < 400) saveAccountSoon(db._accountRef);
    });
  }
  next();
}

function intLimit(value, fallback = 50, max = 100) {
  const n = Number.parseInt(String(value || ""), 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, n);
}

app.get("/api/v1/me", apiAuth, (req, res) => {
  const db = req.apiDb;
  res.json({
    data: {
      business: db.business,
      number: db.number,
      agent: db.agent ? { assistantName: db.agent.assistantName, greeting: db.agent.greeting } : null,
    },
  });
});

app.get("/api/v1/contacts", apiAuth, (req, res) => {
  const db = req.apiDb;
  const limit = intLimit(req.query.limit);
  const all = [...db.contacts].reverse();
  res.json({ contacts: all.slice(0, limit), count: db.contacts.length });
});

app.post("/api/v1/contacts", apiAuth, (req, res) => {
  const db = req.apiDb;
  const out = upsertContact(db, req.body);
  if (out.error) return res.status(out.status).json({ error: out.error });
  emit(db, out.created ? "contact.created" : "contact.updated", { contact: out.contact, source: "api" });
  res.status(out.created ? 201 : 200).json({ contact: out.contact, created: out.created });
});

app.get("/api/v1/contacts/:id", apiAuth, (req, res) => {
  const db = req.apiDb;
  const contact = db.contacts.find((c) => c.id === req.params.id);
  if (!contact) return res.status(404).json({ error: "Contact not found." });
  res.json({ contact });
});

app.patch("/api/v1/contacts/:id", apiAuth, (req, res) => {
  const db = req.apiDb;
  const contact = db.contacts.find((c) => c.id === req.params.id);
  if (!contact) return res.status(404).json({ error: "Contact not found." });
  const b = req.body || {};
  if (b.name !== undefined) contact.name = String(b.name).trim().slice(0, 80) || contact.name;
  if (b.phone !== undefined) {
    const raw = String(b.phone || "").trim();
    const phone = raw ? normalizePhone(raw) : null;
    if (raw && !phone) {
      return res.status(400).json({ error: "The phone number is not valid. Use 10 digits, for example 732-555-0101." });
    }
    contact.phone = phone;
  }
  if (b.email !== undefined) {
    const email = String(b.email || "").trim().toLowerCase().slice(0, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "The email address is not valid." });
    }
    contact.email = email || null;
  }
  if (Array.isArray(b.tags)) {
    contact.tags = [...new Set(b.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean))].slice(0, 12);
  }
  if (b.notes !== undefined) contact.notes = String(b.notes || "").slice(0, 2000);
  contact.updatedAt = now();
  emit(db, "contact.updated", { contact, source: "api" });
  res.json({ contact });
});

app.get("/api/v1/bookings", apiAuth, (req, res) => {
  const db = req.apiDb;
  const limit = intLimit(req.query.limit);
  let list = [...db.bookings].reverse();
  if (req.query.from) list = list.filter((x) => x.day >= String(req.query.from).slice(0, 10));
  if (req.query.to) list = list.filter((x) => x.day <= String(req.query.to).slice(0, 10));
  if (req.query.status) list = list.filter((x) => (x.status || "booked") === String(req.query.status));
  res.json({ bookings: list.slice(0, limit), count: list.length });
});

app.post("/api/v1/bookings", apiAuth, (req, res) => {
  const db = req.apiDb;
  const out = bookFromApi(db, req.body);
  if (out.error) return res.status(out.status).json({ error: out.error });
  emit(db, "booking.created", { booking: out.booking, source: "api" });
  res.status(201).json({ booking: out.booking });
});

app.get("/api/v1/bookings/:id", apiAuth, (req, res) => {
  const db = req.apiDb;
  const booking = db.bookings.find((x) => x.id === req.params.id);
  if (!booking) return res.status(404).json({ error: "Booking not found." });
  res.json({ booking });
});

app.patch("/api/v1/bookings/:id", apiAuth, (req, res) => {
  const db = req.apiDb;
  const booking = db.bookings.find((x) => x.id === req.params.id);
  if (!booking) return res.status(404).json({ error: "Booking not found." });
  const status = String(req.body?.status || "");
  if (status !== "cancelled") {
    return res.status(400).json({ error: "Only status \"cancelled\" can be set here, for example { \"status\": \"cancelled\" }." });
  }
  if ((booking.status || "booked") === "cancelled") {
    return res.status(409).json({ error: "This booking is already cancelled." });
  }
  booking.status = "cancelled";
  booking.cancelledAt = now();
  emit(db, "booking.cancelled", { booking, source: "api" });
  res.json({ booking });
});

app.get("/api/v1/calls", apiAuth, (req, res) => {
  const db = req.apiDb;
  const limit = intLimit(req.query.limit, 20);
  const list = db.calls.slice(0, limit).map((c) => ({
    id: c.id,
    status: c.status,
    from: c.from,
    to: c.to,
    startedAt: c.startedAt,
    endedAt: c.endedAt,
    summary: c.summary,
    booking: c.booking,
    message: c.message,
    transferred: c.transferred,
  }));
  res.json({ calls: list, count: db.calls.length });
});

app.get("/api/v1/calls/:id", apiAuth, (req, res) => {
  const db = req.apiDb;
  const call = db.calls.find((c) => c.id === req.params.id);
  if (!call) return res.status(404).json({ error: "Call not found." });
  res.json({ call });
});

app.get("/api/v1/messages", apiAuth, (req, res) => {
  const db = req.apiDb;
  const limit = intLimit(req.query.limit, 50);
  const list = db.calls
    .filter((c) => c.message)
    .map((c) => ({ callId: c.id, ...c.message, at: c.endedAt || c.startedAt }));
  res.json({ messages: list.slice(0, limit), count: list.length });
});

// ---------- Real calls (Retell AI) ----------

// Signed-in owner: create or update the Retell agent from the business form.
app.post("/api/voice/connect", async (req, res) => {
  const account = accountFor(req);
  if (!account) return res.status(401).json({ error: "Sign in first." });
  const db = session(req, res);
  if (!db.business) return res.status(409).json({ error: "Create the business first." });
  if (!VOICE) {
    return res.status(409).json({ error: "Real calls are off. Add RETELL_API_KEY in Render, then restart the service." });
  }
  try {
    const client = createRetellClient(VOICE);
    await connectVoice({ client, db, business: db.business, config: VOICE, now: new Date() });
    res.json({ state: publicState(db) });
  } catch (e) {
    console.error("Retell connect failed:", e.message);
    res.status(502).json({ error: `Retell did not save the agent. ${e.message}` });
  }
});

// Signed-in owner: Ringline calls the owner's phone through Retell (test call).
const CALL_RATE = new Map();
const CALL_LIMIT = 3;
const CALL_WINDOW_MS = 10 * 60 * 1000;
app.post("/api/voice/test-call", async (req, res) => {
  const account = accountFor(req);
  if (!account) return res.status(401).json({ error: "Sign in first." });
  const db = session(req, res);
  if (!VOICE) {
    return res.status(409).json({ error: "Real calls are off. Add RETELL_API_KEY in Render, then restart the service." });
  }
  if (!db.voice?.agentId) return res.status(409).json({ error: "Connect real calls first." });
  if (!VOICE.fromNumber) {
    return res.status(409).json({
      error: "No real phone number is set yet. Buy a number in Retell, then add RETELL_FROM_NUMBER in Render.",
    });
  }
  const raw = String(req.body?.phone || account.phone || "").trim();
  const to = normalizePhone(raw);
  if (!to) {
    return res.status(400).json({ error: "Add your phone number in Profile, or type a 10 digit US number." });
  }
  const nowMs = Date.now();
  const recent = (CALL_RATE.get(account.id) || []).filter((t) => nowMs - t < CALL_WINDOW_MS);
  if (recent.length >= CALL_LIMIT) {
    res.setHeader("Retry-After", "600");
    return res.status(429).json({ error: "Too many test calls. Wait 10 minutes and try again." });
  }
  recent.push(nowMs);
  CALL_RATE.set(account.id, recent);
  try {
    const client = createRetellClient(VOICE);
    const out = await client.createPhoneCall({
      from_number: VOICE.fromNumber,
      to_number: to,
      override_agent_id: db.voice.agentId,
      metadata: { accountId: account.id },
    });
    res.status(201).json({ ok: true, to: fmtPhone(to), callId: out.call_id || null });
  } catch (e) {
    console.error("Retell test call failed:", e.message);
    res.status(502).json({ error: `Retell refused the call. ${e.message}` });
  }
});

// Public webhook for Retell custom functions (check_slots, book_slot, take_message).
// The secret in the URL picks the account; the signature proves the request came from Retell.
app.post("/api/voice/retell/tools/:secret/:tool", (req, res) => {
  if (!VOICE) return res.status(404).json({ error: "Real calls are off." });
  const sig = req.get("x-retell-signature");
  if (!verifyRetellSignature(req.rawBody ?? "", VOICE.key, sig)) {
    return res.status(401).json({ error: "Bad signature." });
  }
  const account = findAccountByToolSecret(ACCOUNTS, req.params.secret);
  if (!account) return res.status(404).json({ error: "Unknown account." });
  if (!account.data) account.data = fresh();
  const db = account.data;
  const body = req.body || {};
  const out = runTool(db, req.params.tool, body.args || {}, body.call || {}, new Date());
  if (SUPA) saveAccountSoon(account);
  res.json(out);
});

// Public webhook for Retell call events: call_started, call_ended, call_analyzed.
app.post("/api/voice/retell/webhook", (req, res) => {
  if (!VOICE) return res.status(404).send();
  const sig = req.get("x-retell-signature");
  if (!verifyRetellSignature(req.rawBody ?? "", VOICE.key, sig)) {
    return res.status(401).json({ error: "Bad signature." });
  }
  const { event, call } = req.body || {};
  const account = findAccountByAgentId(ACCOUNTS, call?.agent_id);
  if (!account) return res.status(204).send();
  if (!account.data) account.data = fresh();
  const db = account.data;
  const out = applyRetellEvent(db, event, call, new Date());
  if (out.changed && SUPA) saveAccountSoon(account);
  for (const e of out.events) emit(db, e.type, e.data);
  res.status(204).send();
});

app.use("/api", (req, res) => {
  res.status(404).json({ error: "Not found." });
});

const dist = path.join(__dirname, "dist");
app.use(express.static(dist));
app.use((req, res) => {
  res.sendFile(path.join(dist, "index.html"));
});

await loadStorage();

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Ringline demo is running at http://localhost:${PORT}`);
  console.log(`Storage: ${storage}${SUPA && storageNote ? " (Supabase is set but not ready)" : ""}`);
  console.log(`Real calls: ${VOICE ? "retell" : "off (demo only)"}`);
});
