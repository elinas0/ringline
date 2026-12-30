// Supabase storage for Ringline accounts.
// Talks to the Supabase REST API with plain fetch, so no new package is needed.
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (the secret key) in the environment.
// With no keys, Ringline stays in memory mode and this file does nothing.
import { accountRow } from "./accounts.js";

// Read the two settings. Returns null when they are missing or the URL is not https.
export function supabaseConfig(env = process.env) {
  const url = String(env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY || "").trim();
  if (!url || !key) return null;
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(url)) return null;
  return { url, key };
}

// A small Supabase client for two tables: accounts and auth_tokens.
export function createSupabaseStore(cfg, fetchImpl = globalThis.fetch) {
  let lastError = null;
  let lastOkAt = null;

  async function call(method, path, { body, prefer } = {}) {
    const headers = { apikey: cfg.key, Authorization: `Bearer ${cfg.key}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (prefer) headers.Prefer = prefer;
    let res;
    try {
      res = await fetchImpl(`${cfg.url}/rest/v1/${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new Error(`Could not reach Supabase: ${e.message}`);
    }
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      throw new Error(`Supabase ${method} ${path.split("?")[0]} returned ${res.status}: ${text.slice(0, 200)}`);
    }
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  return {
    // Read every account and every sign-in token. Ringline keeps them in memory after this.
    async loadAll() {
      try {
        const accounts = await call("GET", "accounts?select=id,email,data,updated_at");
        const tokens = await call("GET", "auth_tokens?select=token_hash,account_id,expires_at");
        lastOkAt = new Date().toISOString();
        lastError = null;
        return { accounts: accounts || [], tokens: tokens || [] };
      } catch (e) {
        lastError = e.message;
        throw e;
      }
    },

    // Save one account and its sign-in tokens. First the account, then the tokens.
    // Tokens that were signed out since the last save are removed, so a saved token
    // cannot sign in again after a restart.
    async saveAccount(account, tokens = []) {
      try {
        await call("POST", "accounts?on_conflict=id", {
          body: [accountRow(account)],
          prefer: "resolution=merge-duplicates,return=minimal",
        });
        if (!tokens.length) {
          await call("DELETE", `auth_tokens?account_id=eq.${encodeURIComponent(account.id)}`);
        } else {
          await call("POST", "auth_tokens?on_conflict=token_hash", {
            body: tokens.map((t) => ({
              token_hash: t.token_hash,
              account_id: t.account_id,
              expires_at: t.expires_at,
            })),
            prefer: "resolution=merge-duplicates,return=minimal",
          });
          const hashes = tokens.map((t) => String(t.token_hash).replace(/[^0-9a-f]/gi, "")).join(",");
          if (hashes) {
            await call(
              "DELETE",
              `auth_tokens?account_id=eq.${encodeURIComponent(account.id)}&token_hash=not.in.(${hashes})`
            );
          }
        }
        lastOkAt = new Date().toISOString();
        lastError = null;
      } catch (e) {
        lastError = e.message;
        throw e;
      }
    },

    status() {
      return { lastError, lastOkAt };
    },
  };
}
