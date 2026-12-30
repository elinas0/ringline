// Ringline accounts: sign up, sign in, and each account's own profile.
// Demo mode keeps accounts in memory, like the rest of Ringline.
// Passwords are never stored as text: each account keeps a random salt and a scrypt hash.
import crypto from "node:crypto";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN_DAYS = 7;
const PHONE_RE = /^[0-9+().\-\s]{7,30}$/;

export function newAccountStore() {
  return { byEmail: new Map(), byId: new Map(), tokens: new Map(), seq: 0 };
}

export function cleanEmail(raw) {
  return String(raw || "").trim().toLowerCase().slice(0, 120);
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString("hex");
}

function passwordOk(password, salt, hash) {
  const a = Buffer.from(hashPassword(password, salt), "hex");
  const b = Buffer.from(String(hash), "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// The safe view of an account: no salt, no password hash.
export function publicAccount(a) {
  return {
    id: a.id,
    name: a.name,
    email: a.email,
    phone: a.phone,
    company: a.company,
    role: a.role,
    city: a.city,
    profileDone: a.profileDone,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

// A database never sees a raw sign-in token: it keeps this hash only.
export function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

// A sign-in token for the cookie. It lasts 7 days.
export function issueToken(store, account, now = new Date()) {
  const token = crypto.randomBytes(32).toString("hex");
  store.tokens.set(token, {
    accountId: account.id,
    expiresAt: now.getTime() + TOKEN_DAYS * 86400000,
  });
  return token;
}

export function accountFromToken(store, token, now = new Date()) {
  if (!token) return null;
  // A token issued on this server is kept under the raw value.
  // A token loaded from a database is kept under its hash.
  const key = store.tokens.has(token) ? token : hashToken(token);
  const entry = store.tokens.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now.getTime()) {
    store.tokens.delete(key);
    return null;
  }
  return store.byId.get(entry.accountId) || null;
}

export function endSession(store, token) {
  if (!token) return;
  store.tokens.delete(token);
  store.tokens.delete(hashToken(token));
}

// The account as one database row. Runtime links (account ref, session id) are removed.
export function accountRow(account) {
  const copy = { ...account };
  if (copy.data && typeof copy.data === "object") {
    copy.data = { ...copy.data };
    delete copy.data._accountRef;
    delete copy.data._sid;
  }
  return {
    id: copy.id,
    email: copy.email,
    data: copy,
    updated_at: copy.updatedAt || new Date().toISOString(),
  };
}

// The tokens to save for one account. Each one is saved as a hash, never as the raw value.
export function tokensForAccount(store, account) {
  const out = [];
  for (const [key, entry] of store.tokens) {
    if (entry.accountId !== account.id) continue;
    out.push({
      token_hash: entry.tokenHash || hashToken(key),
      account_id: account.id,
      expires_at: entry.expiresAt,
    });
  }
  return out;
}

// Put accounts and tokens loaded from a database back into the memory store.
// Returns the loaded accounts so the caller can link each one to its data.
export function loadAccounts(store, rows = [], tokenRows = [], now = new Date()) {
  const list = [];
  for (const row of rows) {
    const account = row && row.data ? row.data : row;
    if (!account || !account.id || !account.email) continue;
    store.byEmail.set(account.email, account);
    store.byId.set(account.id, account);
    const n = Number(String(account.id).replace(/^acct-/, ""));
    if (Number.isFinite(n) && n > store.seq) store.seq = n;
    list.push(account);
  }
  for (const t of tokenRows) {
    const expiresAt = Number(t.expires_at);
    if (!t.token_hash || !t.account_id || !(expiresAt > now.getTime())) continue;
    store.tokens.set(t.token_hash, {
      accountId: t.account_id,
      expiresAt,
      tokenHash: t.token_hash,
    });
  }
  return list;
}

// Create an account. Returns { account, token } or { error, status }.
export function signup(store, input, now = new Date()) {
  const b = input || {};
  const name = String(b.name || "").trim().slice(0, 80);
  const email = cleanEmail(b.email);
  const password = String(b.password || "");
  if (!name) return { error: "Add your name.", status: 400 };
  if (!email || !EMAIL_RE.test(email)) return { error: "Add a valid email address.", status: 400 };
  if (password.length < 8) return { error: "Use at least 8 characters for the password.", status: 400 };
  if (password.length > 200) {
    return { error: "The password is too long. Use 200 characters or fewer.", status: 400 };
  }
  if (store.byEmail.has(email)) {
    return { error: "An account with this email already exists. Sign in instead.", status: 409 };
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const account = {
    id: `acct-${++store.seq}`,
    name,
    email,
    salt,
    passwordHash: hashPassword(password, salt),
    phone: "",
    company: "",
    role: "",
    city: "",
    profileDone: false,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    // Each account has its own Ringline demo: business, number, calendar, keys, webhooks.
    data: null,
  };
  store.byEmail.set(email, account);
  store.byId.set(account.id, account);
  return { account, token: issueToken(store, account, now) };
}

// Check the email and password. One message for both, so it does not say which was wrong.
export function login(store, input, now = new Date()) {
  const b = input || {};
  const email = cleanEmail(b.email);
  const password = String(b.password || "");
  const account = email ? store.byEmail.get(email) : null;
  const bad = { error: "The email or password is not correct.", status: 401 };
  if (!account || !password || !passwordOk(password, account.salt, account.passwordHash)) return bad;
  return { account, token: issueToken(store, account, now) };
}

// Save the account's own profile (name, phone, company, role, city).
export function updateProfile(account, input, now = new Date()) {
  const b = input || {};
  const next = {};
  if (b.name !== undefined) {
    const name = String(b.name || "").trim().slice(0, 80);
    if (!name) return { error: "Add your name.", status: 400 };
    next.name = name;
  }
  if (b.phone !== undefined) {
    const phone = String(b.phone || "").trim();
    if (phone && !PHONE_RE.test(phone)) {
      return { error: "Add a valid phone number, for example 732-555-0101.", status: 400 };
    }
    next.phone = phone;
  }
  for (const key of ["company", "role", "city"]) {
    if (b[key] !== undefined) next[key] = String(b[key] || "").trim().slice(0, 80);
  }
  Object.assign(account, next);
  account.profileDone = true;
  account.updatedAt = now.toISOString();
  return { account };
}

// Change the password. The current password must be correct.
export function changePassword(account, input, now = new Date()) {
  const b = input || {};
  const current = String(b.current || "");
  const next = String(b.next || "");
  if (!passwordOk(current, account.salt, account.passwordHash)) {
    return { error: "The current password is not correct.", status: 401 };
  }
  if (next.length < 8) return { error: "Use at least 8 characters for the new password.", status: 400 };
  if (next.length > 200) {
    return { error: "The new password is too long. Use 200 characters or fewer.", status: 400 };
  }
  account.salt = crypto.randomBytes(16).toString("hex");
  account.passwordHash = hashPassword(next, account.salt);
  account.updatedAt = now.toISOString();
  return { account };
}
