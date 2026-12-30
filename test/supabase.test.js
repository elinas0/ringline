import test from "node:test";
import assert from "node:assert/strict";
import {
  accountFromToken,
  endSession,
  hashToken,
  loadAccounts,
  login,
  newAccountStore,
  signup,
  tokensForAccount,
} from "../accounts.js";
import { createSupabaseStore, supabaseConfig } from "../supabase.js";

const NOW = new Date(2026, 11, 30, 10, 0, 0);
const KEY = "sb_secret_test";
const CFG = { url: "https://demo.supabase.co", key: KEY };

// A tiny fake of the two Supabase tables, with the same REST shapes Ringline uses.
function fakeSupabase() {
  const accounts = new Map();
  const tokens = new Map();
  const requests = [];
  const json = (value) => new Response(JSON.stringify(value), { status: 200 });

  async function fetchImpl(url, opts = {}) {
    const u = new URL(url);
    const method = opts.method || "GET";
    const headers = opts.headers || {};
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    requests.push({ method, url, headers, body });
    if (headers.apikey !== KEY || headers.Authorization !== `Bearer ${KEY}`) {
      return new Response("Unauthorized", { status: 401 });
    }
    const path = u.pathname.replace(/^\/rest\/v1\//, "");
    if (method === "GET" && path === "accounts") return json([...accounts.values()]);
    if (method === "GET" && path === "auth_tokens") return json([...tokens.values()]);
    if (method === "POST" && path === "accounts") {
      for (const row of body) accounts.set(row.id, row);
      return new Response(null, { status: 201 });
    }
    if (method === "POST" && path === "auth_tokens") {
      for (const row of body) tokens.set(row.token_hash, row);
      return new Response(null, { status: 201 });
    }
    if (method === "DELETE" && path === "auth_tokens") {
      const accountId = String(u.searchParams.get("account_id") || "").replace(/^eq\./, "");
      const notIn = /^not\.in\.\(([^)]*)\)$/.exec(u.searchParams.get("token_hash") || "");
      const keep = notIn ? new Set(notIn[1].split(",").filter(Boolean)) : null;
      for (const [hash, t] of tokens) {
        if (t.account_id === accountId && (!keep || !keep.has(hash))) tokens.delete(hash);
      }
      return new Response(null, { status: 204 });
    }
    return new Response("not found", { status: 404 });
  }
  return { fetchImpl, accounts, tokens, requests };
}

function accountWithDemo(store) {
  const out = signup(store, { name: "Sam", email: "sam@example.com", password: "12345678" }, NOW);
  out.account.data = {
    business: { id: "biz-1", name: "Bloom Studio" },
    bookings: [{ id: "bk-1", day: "2026-12-31" }],
    apiKeys: [{ id: "key-1", hash: "abc123" }],
    _accountRef: out.account,
    _sid: "acct-acct-1",
  };
  return out;
}

test("config: no keys means memory mode, and the URL must be https", () => {
  assert.equal(supabaseConfig({}), null);
  assert.equal(supabaseConfig({ SUPABASE_URL: "https://demo.supabase.co" }), null);
  assert.equal(supabaseConfig({ SUPABASE_SERVICE_ROLE_KEY: KEY }), null);
  assert.equal(supabaseConfig({ SUPABASE_URL: "http://demo.supabase.co", SUPABASE_SERVICE_ROLE_KEY: KEY }), null);
  assert.deepEqual(
    supabaseConfig({ SUPABASE_URL: "https://demo.supabase.co/", SUPABASE_SERVICE_ROLE_KEY: KEY }),
    CFG
  );
  assert.deepEqual(supabaseConfig({ SUPABASE_URL: CFG.url, SUPABASE_SECRET_KEY: KEY }), CFG);
});

test("save then load: an account, its demo data and its sign-in token come back after a restart", async () => {
  const fake = fakeSupabase();
  const db = createSupabaseStore(CFG, fake.fetchImpl);
  const store = newAccountStore();
  const { account, token } = accountWithDemo(store);

  await db.saveAccount(account, tokensForAccount(store, account));
  assert.equal(db.status().lastError, null);
  assert.ok(db.status().lastOkAt);

  // The database row has no runtime links and no raw token.
  assert.equal(fake.accounts.get("acct-1").data.data._accountRef, undefined);
  assert.equal(fake.accounts.get("acct-1").data.data._sid, undefined);
  const savedToken = [...fake.tokens.values()][0];
  assert.equal(savedToken.token_hash, hashToken(token));
  assert.notEqual(savedToken.token_hash, token);
  assert.equal(JSON.stringify([...fake.tokens.values()]).includes(token), false);

  // "Restart": a new empty memory store loads from Supabase.
  const store2 = newAccountStore();
  const loaded = await db.loadAll();
  const list = loadAccounts(store2, loaded.accounts, loaded.tokens);
  assert.equal(list.length, 1);
  const again = store2.byId.get("acct-1");
  assert.equal(again.data.business.name, "Bloom Studio");
  assert.equal(again.data.bookings[0].id, "bk-1");
  assert.equal(again.data._accountRef, undefined);
  assert.equal(accountFromToken(store2, token, NOW), again);
  assert.equal(login(store2, { email: "sam@example.com", password: "12345678" }, NOW).error, undefined);

  // The next account number continues after the loaded ones.
  const next = signup(store2, { name: "Two", email: "two@example.com", password: "12345678" }, NOW);
  assert.equal(next.account.id, "acct-2");
});

test("sign out: the removed token is deleted from the database too", async () => {
  const fake = fakeSupabase();
  const db = createSupabaseStore(CFG, fake.fetchImpl);
  const store = newAccountStore();
  const { account, token } = accountWithDemo(store);
  await db.saveAccount(account, tokensForAccount(store, account));
  assert.equal(fake.tokens.size, 1);

  endSession(store, token);
  await db.saveAccount(account, tokensForAccount(store, account));
  assert.equal(fake.tokens.size, 0);

  const store2 = newAccountStore();
  const loaded = await db.loadAll();
  loadAccounts(store2, loaded.accounts, loaded.tokens);
  assert.equal(accountFromToken(store2, token, NOW), null);
});

test("a wrong key fails clearly and is kept in the status", async () => {
  const fake = fakeSupabase();
  const db = createSupabaseStore({ url: CFG.url, key: "sb_secret_wrong" }, fake.fetchImpl);
  await assert.rejects(() => db.loadAll(), /returned 401/);
  assert.match(db.status().lastError, /returned 401/);

  const store = newAccountStore();
  const { account } = accountWithDemo(store);
  await assert.rejects(() => db.saveAccount(account, tokensForAccount(store, account)), /returned 401/);
});

test("load: expired tokens are dropped and bad rows are skipped", () => {
  const store = newAccountStore();
  const expired = { token_hash: "a".repeat(64), account_id: "acct-1", expires_at: NOW.getTime() - 1000 };
  const live = { token_hash: "b".repeat(64), account_id: "acct-1", expires_at: NOW.getTime() + 100000 };
  const list = loadAccounts(
    store,
    [{ id: "acct-1", email: "sam@example.com", data: { id: "acct-1", email: "sam@example.com", data: null } }, { junk: true }],
    [expired, live],
    NOW
  );
  assert.equal(list.length, 1);
  assert.equal(store.tokens.has(expired.token_hash), false);
  assert.equal(store.tokens.has(live.token_hash), true);
  assert.equal(accountFromToken(store, "b".repeat(64), NOW), store.byId.get("acct-1"));
});
