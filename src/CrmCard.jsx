// "Connect your CRM" card: API keys, webhooks and recent deliveries.
// Kept in its own file so App.jsx stays small.
import { useState } from "react";
import VoiceCard from "./VoiceCard.jsx";

async function api(path, body, method) {
  const headers = {};
  try {
    const sid = localStorage.getItem("ringline.sid");
    if (sid) headers["x-ringline-session"] = sid;
  } catch {
    /* storage is off */
  }
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(path, {
    method: method || (body === undefined ? "GET" : "POST"),
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

export default function CrmCard({ state, baseUrl, onState, onError }) {
  const [busy, setBusy] = useState("");
  const [keyLabel, setKeyLabel] = useState("");
  const [newKey, setNewKey] = useState(null);
  const [hookUrl, setHookUrl] = useState("");
  const [hookEvents, setHookEvents] = useState(["*"]);
  const [newSecret, setNewSecret] = useState(null);
  const [copied, setCopied] = useState("");

  const apiKeys = state.api?.keys || [];
  const webhooks = state.api?.webhooks || [];
  const deliveries = state.api?.deliveries || [];
  const hookEventList = state.api?.events || [];

  async function run(label, fn) {
    setBusy(label);
    onError("");
    try {
      await fn();
    } catch (e) {
      onError(e.message);
    } finally {
      setBusy("");
    }
  }

  const createKey = () =>
    run("key", async () => {
      const data = await api("/api/keys", { label: keyLabel });
      onState(data.state);
      setNewKey({ key: data.key, label: data.apiKey.label });
      setKeyLabel("");
    });

  const revokeKey = (id) =>
    run("key", async () => {
      const data = await api(`/api/keys/${id}`, undefined, "DELETE");
      onState(data.state);
    });

  const removeHook = (id) =>
    run("hook", async () => {
      const data = await api(`/api/webhooks/${id}`, undefined, "DELETE");
      onState(data.state);
    });

  const testHook = (id) =>
    run(`test-${id}`, async () => {
      const data = await api(`/api/webhooks/${id}/test`, {});
      onState(data.state);
    });

  function toggleHookEvent(ev) {
    setHookEvents((list) => {
      if (ev === "*") return ["*"];
      const base = list.filter((x) => x !== "*");
      const next = base.includes(ev) ? base.filter((x) => x !== ev) : [...base, ev];
      return next.length ? next : ["*"];
    });
  }

  async function copyText(text, tag) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(tag);
      setTimeout(() => setCopied(""), 1500);
    } catch {
      onError("Copy failed. Select the text and copy it yourself.");
    }
  }

  return (
    <>
    <VoiceCard
      key={`${state.account?.id || "guest"}-${state.business?.createdAt || ""}`}
      state={state}
      account={state.account || null}
      onState={onState}
      onError={onError}
    />
    <section className="card">
      <div className="card-head">
        <div>
          <div className="kicker">Connect your CRM</div>
          <h2>API and webhooks</h2>
        </div>
        <a
          className="btn ghost small"
          href="https://github.com/elinas0/ringline/blob/main/docs/API.md"
          target="_blank"
          rel="noreferrer"
        >
          API guide
        </a>
      </div>
      <p className="lead">
        Your CRM or another app can read bookings, calls and messages, add contacts, and book times.
        Ringline can also send a signed webhook to your URL when something happens.
      </p>
      <div className="dev-cols">
        <div>
          <div className="label">API keys</div>
          {apiKeys.length === 0 ? (
            <p className="hint">No key yet. Create one for your CRM.</p>
          ) : (
            <ul className="key-list">
              {apiKeys.map((k) => (
                <li key={k.id}>
                  <div>
                    <b>{k.label}</b> <code>…{k.hint}</code>{" "}
                    <span className="muted small">
                      {k.lastUsedAt ? `last used ${new Date(k.lastUsedAt).toLocaleTimeString()}` : "not used yet"}
                    </span>
                  </div>
                  <button className="btn ghost small" onClick={() => revokeKey(k.id)} disabled={!!busy}>
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="hook-form"
            onSubmit={(e) => {
              e.preventDefault();
              createKey();
            }}
          >
            <label className="field">
              <span>Key name</span>
              <input
                value={keyLabel}
                onChange={(e) => setKeyLabel(e.target.value)}
                placeholder="HubSpot"
                maxLength={40}
              />
            </label>
            <button className="btn primary small" type="submit" disabled={!!busy}>
              {busy === "key" ? "Creating…" : "Create API key"}
            </button>
          </form>
          {newKey && (
            <div className="secret-box">
              <b>Copy this key now. Ringline shows it once.</b>
              <div className="code-row">
                <code>{newKey.key}</code>
                <button className="btn ghost small" type="button" onClick={() => copyText(newKey.key, "key")}>
                  {copied === "key" ? "Copied" : "Copy"}
                </button>
              </div>
              <p className="hint">
                Example: <code>curl -H &quot;Authorization: Bearer {newKey.key}&quot; {baseUrl}/api/v1/bookings</code>
              </p>
            </div>
          )}
        </div>

        <div>
          <div className="label">Webhooks</div>
          {webhooks.length === 0 ? (
            <p className="hint">No webhook yet. Add the URL your CRM gives you.</p>
          ) : (
            <ul className="key-list">
              {webhooks.map((w) => (
                <li key={w.id}>
                  <div>
                    <b>{w.url}</b>
                  </div>
                  <div className="muted small">
                    {w.events.includes("*") ? "All events" : w.events.join(", ")} · secret {w.secretHint}
                  </div>
                  <div className="row-actions">
                    <button className="btn ghost small" onClick={() => testHook(w.id)} disabled={!!busy}>
                      {busy === `test-${w.id}` ? "Sending…" : "Send test"}
                    </button>
                    <button className="btn ghost small" onClick={() => removeHook(w.id)} disabled={!!busy}>
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <form
            className="hook-form"
            onSubmit={(e) => {
              e.preventDefault();
              run("hook", async () => {
                const data = await api("/api/webhooks", { url: hookUrl, events: hookEvents });
                onState(data.state);
                setNewSecret({ secret: data.secret, url: data.webhook.url });
                setHookUrl("");
              });
            }}
          >
            <label className="field">
              <span>Webhook URL</span>
              <input
                value={hookUrl}
                onChange={(e) => setHookUrl(e.target.value)}
                placeholder="https://crm.example.com/hooks/ringline"
                maxLength={500}
              />
            </label>
            <div className="field">
              <span>Send me these events</span>
              <div className="chips">
                <button
                  type="button"
                  className={`chip ${hookEvents.includes("*") ? "on" : ""}`}
                  aria-pressed={hookEvents.includes("*")}
                  onClick={() => toggleHookEvent("*")}
                >
                  All events
                </button>
                {hookEventList.map((ev) => (
                  <button
                    type="button"
                    key={ev}
                    className={`chip ${hookEvents.includes(ev) ? "on" : ""}`}
                    aria-pressed={hookEvents.includes(ev)}
                    onClick={() => toggleHookEvent(ev)}
                  >
                    {ev}
                  </button>
                ))}
              </div>
            </div>
            <button className="btn primary small" type="submit" disabled={!!busy || !hookUrl.trim()}>
              {busy === "hook" ? "Adding…" : "Add webhook"}
            </button>
          </form>
          {newSecret && (
            <div className="secret-box">
              <b>Copy this signing secret now. Ringline shows it once.</b>
              <div className="code-row">
                <code>{newSecret.secret}</code>
                <button className="btn ghost small" type="button" onClick={() => copyText(newSecret.secret, "secret")}>
                  {copied === "secret" ? "Copied" : "Copy"}
                </button>
              </div>
              <p className="hint">
                Ringline signs every webhook body with this secret in the <code>X-Ringline-Signature</code> header
                (HMAC-SHA256).
              </p>
            </div>
          )}
        </div>
      </div>
      {deliveries.length > 0 && (
        <div className="deliveries">
          <div className="label">Recent webhook deliveries</div>
          <ul className="key-list">
            {deliveries.slice(0, 5).map((d) => (
              <li key={d.id}>
                <div>
                  <code>{d.event}</code> → {d.url}{" "}
                  <span className={d.status === "ok" ? "ok" : "bad"}>
                    {d.status === "ok" ? `sent (${d.httpStatus})` : `failed (${d.error})`}
                  </span>{" "}
                  <span className="muted small">{new Date(d.at).toLocaleTimeString()}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="hint">
        Demo limit: keys and webhooks belong to this browser&apos;s demo and reset when the server restarts.
        The API allows 120 requests a minute per key. Webhooks go only to public addresses.
      </p>
    </section>
    </>
  );
}
