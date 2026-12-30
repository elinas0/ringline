// "Real calls" card: connects the Ringline agent to Retell AI for real phone calls.
// Kept in its own file so App.jsx stays small.
import { useState } from "react";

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

export default function VoiceCard({ state, account, onState, onError }) {
  const [busy, setBusy] = useState("");
  const [phone, setPhone] = useState(account?.phone || "");
  const [note, setNote] = useState("");

  const voice = state.voice || {};
  const configured = !!voice.configured;
  const connected = !!voice.connected;
  const numberReady = !!voice.number;
  const agentName = state.agent?.assistantName || "Ava";

  async function run(label, fn) {
    setBusy(label);
    onError("");
    setNote("");
    try {
      await fn();
    } catch (e) {
      onError(e.message);
    } finally {
      setBusy("");
    }
  }

  const connect = () =>
    run("connect", async () => {
      const data = await api("/api/voice/connect", {});
      onState(data.state);
      setNote(
        data.state.voice?.connected
          ? "Saved. The agent is connected to Retell. Click Connect again after you change your business form."
          : ""
      );
    });

  const testCall = () =>
    run("call", async () => {
      const data = await api("/api/voice/test-call", { phone });
      setNote(`Calling ${data.to} now. Answer your phone and talk to ${agentName}.`);
    });

  return (
    <section className="card">
      <div className="card-head">
        <div>
          <div className="kicker">Step 3b · Real calls</div>
          <h2>Real phone calls</h2>
        </div>
        <span className="demo-badge small">{configured ? (connected ? "Live" : "Ready") : "Demo"}</span>
      </div>

      {!configured && (
        <p className="lead">
          Real calls are off. Ringline is in demo mode, so numbers and calls are simulated. To turn on
          real calls, add <code>RETELL_API_KEY</code> in Render → ringline → Environment, then restart
          the service.
        </p>
      )}

      {configured && !account && (
        <p className="lead">
          Sign in and add your business to connect a real phone line. Real calls need an account, so
          Ringline knows which calendar and call history they belong to.
        </p>
      )}

      {configured && account && (
        <>
          <p className="lead">
            Connect {agentName} to Retell AI. Real callers dial your phone number, {agentName} answers,
            books open times on your calendar and saves each call in your call history.
          </p>
          <div className="facts">
            <span>
              <b>Agent</b> {connected ? "connected to Retell" : "not connected yet"}
              {voice.updatedAt ? ` · last saved ${new Date(voice.updatedAt).toLocaleString()}` : ""}
            </span>
            <span>
              <b>Real number</b> {numberReady ? voice.numberDisplay : "not set yet"}
            </span>
          </div>

          {!connected && (
            <p className="hint">
              First click Connect real calls while the service is awake. If the page waits a few
              seconds, that is Render waking the service.
            </p>
          )}

          <div className="call-actions">
            <button className="btn primary" type="button" onClick={connect} disabled={!!busy}>
              {busy === "connect" ? "Connecting…" : connected ? "Update agent in Retell" : "Connect real calls"}
            </button>
          </div>

          {connected && (
            <>
              <div className="number-row">
                <label className="field inline">
                  <span>Your phone</span>
                  <input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="201-555-0120"
                    inputMode="tel"
                  />
                </label>
                <button
                  className="btn ghost"
                  type="button"
                  onClick={testCall}
                  disabled={!!busy || !numberReady}
                  title={numberReady ? "Ringline calls this phone through Retell" : "Buy a number in Retell first"}
                >
                  {busy === "call" ? "Calling…" : "Call my phone"}
                </button>
              </div>
              <p className="hint">
                {numberReady
                  ? "Call my phone makes a real test call through Retell. It costs about 10 cents a minute. You can ask for the hours, a price, or book a time."
                  : "No real number yet. After you buy a number in Retell, add RETELL_FROM_NUMBER in Render (for example +12015550100), then restart the service."}
              </p>
            </>
          )}

          {note && <p className="hint">{note}</p>}
          <p className="hint">
            Real calls are saved with your account. Demo calls and the made-up demo number reset when
            the service restarts (or when you click Reset).
          </p>
        </>
      )}
    </section>
  );
}
