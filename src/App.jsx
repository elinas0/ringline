import { useEffect, useRef, useState } from "react";
import "./App.css";
import { AuthCard, ProfileCard } from "./Accounts.jsx";
import CrmCard from "./CrmCard.jsx";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_PICK = [
  ["Mon", 1],
  ["Tue", 2],
  ["Wed", 3],
  ["Thu", 4],
  ["Fri", 5],
  ["Sat", 6],
  ["Sun", 0],
];

const SAMPLE = {
  name: "Bloom Studio",
  type: "Hair salon",
  address: "14 George Street, New Brunswick, NJ",
  open: "09:00",
  close: "18:00",
  days: [1, 2, 3, 4, 5, 6],
  services: [
    { name: "Haircut", price: "35", minutes: "30" },
    { name: "Hair colour", price: "95", minutes: "90" },
    { name: "Beard trim", price: "15", minutes: "15" },
  ],
  faqs: "Do you take walk-ins? - Yes, when we have a free chair.\nIs there parking? - Yes, free parking behind the shop.",
  transferPhone: "732-555-0120",
  aiDisclosure: true,
  recordingLine: true,
};

function emptyForm() {
  return {
    name: "",
    type: "",
    address: "",
    open: "09:00",
    close: "18:00",
    days: [1, 2, 3, 4, 5],
    services: [{ name: "", price: "", minutes: "30" }],
    faqs: "",
    transferPhone: "",
    aiDisclosure: true,
    recordingLine: true,
  };
}

function formFromBusiness(b) {
  return {
    name: b.name,
    type: b.type,
    address: b.address,
    open: b.open,
    close: b.close,
    days: b.days,
    services: b.services.map((s) => ({ name: s.name, price: String(s.price), minutes: String(s.minutes) })),
    faqs: b.faqs.map((f) => `${f.q} - ${f.a}`).join("\n"),
    transferPhone: b.transferPhone ? b.transferPhone.replace(/^\+1/, "") : "",
    aiDisclosure: b.aiDisclosure,
    recordingLine: b.recordingLine,
  };
}

function visitorId() {
  // One demo per browser, so many visitors can use the link at the same time.
  try {
    let id = localStorage.getItem("ringline.sid");
    if (!id) {
      id = crypto.randomUUID().replace(/-/g, "");
      localStorage.setItem("ringline.sid", id);
    }
    return id;
  } catch {
    return "";
  }
}

async function api(path, body, method) {
  const headers = {};
  const sid = visitorId();
  if (sid) headers["x-ringline-session"] = sid;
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

function weekFrom(todayKey) {
  const [y, m, d] = todayKey.split("-").map(Number);
  const base = new Date(y, m - 1, d, 12);
  return Array.from({ length: 7 }, (_, i) => {
    const dt = new Date(base);
    dt.setDate(base.getDate() + i);
    return {
      key: `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`,
      weekday: dt.getDay(),
      label: `${DAY_NAMES[dt.getDay()]} ${dt.getDate()} ${MONTHS[dt.getMonth()]}`,
    };
  });
}

function capital(text) {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

export default function App() {
  const [state, setState] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [speakOn, setSpeakOn] = useState(true);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [area, setArea] = useState("201");
  const [numbers, setNumbers] = useState(null);
  const [text, setText] = useState("");
  const [thinking, setThinking] = useState(false);
  const [listening, setListening] = useState(false);
  const [listenOn, setListenOn] = useState(false);
  const listenOnRef = useRef(false);
  const recRef = useRef(null);
  const activeRef = useRef(null);
  const thinkingRef = useRef(false);
  const sendRef = useRef(null);
  const bottomRef = useRef(null);
  const [showProfile, setShowProfile] = useState(false);
  const [guest, setGuest] = useState(false);
  const [authStart, setAuthStart] = useState("signup");

  useEffect(() => {
    api("/api/state")
      .then(setState)
      .catch((e) => setError(e.message));
  }, []);

  const account = state?.account || null;

  const active = state?.calls?.find((c) => c.status === "active") || null;
  const ended = state?.calls?.filter((c) => c.status === "ended") || [];
  const turnCount = active?.turns?.length || 0;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "nearest" });
  }, [turnCount, thinking]);

  activeRef.current = active;
  thinkingRef.current = thinking;

  // Caller voice: the browser turns speech into text (Chrome, Edge and Safari can do this).
  const canListen =
    typeof window !== "undefined" && !!(window.SpeechRecognition || window.webkitSpeechRecognition);

  function stopListening() {
    listenOnRef.current = false;
    setListenOn(false);
    setListening(false);
    try {
      recRef.current?.stop();
    } catch {
      /* already stopped */
    }
    recRef.current = null;
  }

  function startListening() {
    if (!canListen || recRef.current || thinkingRef.current || !activeRef.current) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    let rec;
    try {
      rec = new SR();
    } catch {
      return;
    }
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onstart = () => setListening(true);
    rec.onresult = (e) => {
      const said = String(e.results?.[0]?.[0]?.transcript || "").trim();
      if (said) sendRef.current?.(said);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        setError("The browser blocked the microphone. Allow the microphone in the address bar and try again.");
        listenOnRef.current = false;
        setListenOn(false);
      } else if (e.error === "audio-capture") {
        setError("No microphone was found. Type the caller's words instead.");
        listenOnRef.current = false;
        setListenOn(false);
      }
    };
    rec.onend = () => {
      recRef.current = null;
      setListening(false);
      // Keep the mic open for the next caller line, after Ava finishes speaking.
      if (listenOnRef.current && activeRef.current && !thinkingRef.current) {
        setTimeout(() => {
          if (listenOnRef.current && activeRef.current && !thinkingRef.current && !recRef.current) startListening();
        }, 300);
      }
    };
    recRef.current = rec;
    try {
      rec.start();
    } catch {
      recRef.current = null;
    }
  }

  function toggleListen() {
    if (listenOnRef.current) {
      stopListening();
      return;
    }
    if (!canListen) {
      setError("This browser cannot listen to speech. Use Chrome, Edge or Safari, or type the caller's words.");
      return;
    }
    setError("");
    listenOnRef.current = true;
    setListenOn(true);
    startListening();
  }

  function say(line, after) {
    const done = () => {
      if (typeof after === "function") after();
    };
    if (!speakOn || typeof window === "undefined" || !window.speechSynthesis) {
      done();
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(line);
      u.rate = 1.05;
      u.onend = done;
      u.onerror = done;
      window.speechSynthesis.speak(u);
    } catch {
      done();
    }
  }

  async function run(label, fn) {
    setBusy(label);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }

  function submitForm(e) {
    e.preventDefault();
    run("form", async () => {
      const payload = {
        ...form,
        services: form.services.map((s) => ({
          name: s.name,
          price: s.price === "" ? NaN : Number(s.price),
          minutes: Number(s.minutes) || 30,
        })),
      };
      const data = await api("/api/business", payload);
      setState(data.state);
      setEditing(false);
      setNumbers(null);
      setText("");
    });
  }

  function startEdit() {
    setForm(formFromBusiness(state.business));
    setEditing(true);
    setNumbers(null);
    setError("");
  }

  const findNumbers = () =>
    run("numbers", async () => {
      const data = await api(`/api/numbers?area=${area}`);
      setNumbers(data.numbers);
    });

  const claim = (e164) =>
    run("claim", async () => {
      const data = await api("/api/numbers/claim", { e164 });
      setState(data.state);
      setNumbers(null);
    });

  const startCall = () =>
    run("call", async () => {
      const data = await api("/api/calls", {});
      setState(data.state);
      const call = data.state.calls.find((c) => c.id === data.callId);
      if (call) say(call.turns[0].text);
    });

  const endCall = () =>
    run("end", async () => {
      stopListening();
      if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
      const data = await api(`/api/calls/${active.id}/end`, {});
      setState(data.state);
    });

  async function send(textOverride) {
    const value = (textOverride ?? text).trim();
    if (!active || !value || thinkingRef.current) return;
    setText("");
    thinkingRef.current = true;
    setThinking(true);
    setError("");
    let reply = "";
    try {
      const [data] = await Promise.all([
        api(`/api/calls/${active.id}/messages`, { text: value }),
        new Promise((r) => setTimeout(r, 450)),
      ]);
      setState(data.state);
      reply = data.reply;
    } catch (e) {
      setError(e.message);
    } finally {
      thinkingRef.current = false;
      setThinking(false);
    }
    // Speak the reply first, then listen again if the caller turned the mic on.
    if (reply) say(reply, () => {
      if (listenOnRef.current && activeRef.current) startListening();
    });
    else if (listenOnRef.current && activeRef.current) startListening();
  }
  sendRef.current = send;

  function signedIn(nextState) {
    setState(nextState);
    setGuest(false);
  }

  function savedProfile(nextState) {
    setState(nextState);
    setShowProfile(false);
  }

  const signOut = () =>
    run("auth", async () => {
      stopListening();
      if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
      const data = await api("/api/auth/logout", {});
      setState(data.state);
      setShowProfile(false);
      setGuest(false);
      setEditing(false);
      setNumbers(null);
    });

  function tryGuest() {
    setError("");
    setGuest(true);
  }

  const reset = () =>
    run("reset", async () => {
      stopListening();
      if (typeof window !== "undefined" && window.speechSynthesis) window.speechSynthesis.cancel();
      const data = await api("/api/reset", {});
      setState(data.state);
      setForm(emptyForm());
      setEditing(false);
      setNumbers(null);
      setText("");
    });

  if (!state) {
    return (
      <div className="boot">
        {error ? <p role="alert">{error}</p> : <p>Loading Ringline…</p>}
      </div>
    );
  }

  const business = state.business;
  const agent = state.agent;
  const number = state.number;
  const showForm = !business || editing;
  const firstSvc = business?.services?.[0]?.name?.toLowerCase();
  const chips = business
    ? [
        `Book a ${firstSvc}`,
        "What are your hours?",
        `How much is a ${firstSvc}?`,
        "Can I talk to a person?",
      ]
    : [];

  // form helpers
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const toggleDay = (val) =>
    setForm((f) => ({
      ...f,
      days: f.days.includes(val) ? f.days.filter((d) => d !== val) : [...f.days, val].sort((a, b) => a - b),
    }));
  const setService = (i, k) => (e) =>
    setForm((f) => ({
      ...f,
      services: f.services.map((s, j) => (j === i ? { ...s, [k]: e.target.value } : s)),
    }));
  const addService = () =>
    setForm((f) => ({ ...f, services: [...f.services, { name: "", price: "", minutes: "30" }] }));
  const removeService = (i) =>
    setForm((f) => ({ ...f, services: f.services.filter((_, j) => j !== i) }));

  const week = weekFrom(state.today);
  const baseUrl = typeof window !== "undefined" ? window.location.origin : "";
  const canUse = !!account || guest;
  const profileOpen = !!account && (showProfile || !account.profileDone);
  const lastEnded = ended[0] || null;
  const pendingSlots =
    active?.stage === "booking_slot" && active.pending?.purpose === "book" ? active.pending.labels || [] : null;
  const callChips = pendingSlots ? pendingSlots.map((label, i) => `${i + 1}) ${label}`) : chips;

  return (
    <div className="page">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" />
              </svg>
            </span>
            <div>
              <div className="brand-name">Ringline</div>
              <div className="brand-sub">Your phone agent, live in minutes</div>
            </div>
          </div>
          <div className="topbar-actions">
            {account ? (
              <>
                <span className="account-chip" title={account.email}>
                  {account.name}
                </span>
                <button className="btn ghost small" type="button" onClick={() => setShowProfile((v) => !v)}>
                  Profile
                </button>
                <button className="btn ghost small" type="button" onClick={signOut} disabled={!!busy}>
                  Sign out
                </button>
              </>
            ) : guest ? (
              <>
                <span className="demo-badge">Demo mode</span>
                <button
                  className="btn ghost small"
                  type="button"
                  onClick={() => {
                    setGuest(false);
                    setAuthStart("signin");
                    setError("");
                  }}
                >
                  Sign in
                </button>
              </>
            ) : (
              <span className="demo-badge">Demo mode</span>
            )}
            {canUse && (
              <button className="btn ghost small" onClick={reset} disabled={!!busy}>
                Reset
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="wrap">
        <section className="hero">
          <h1>Tell us about your business. Get an agent that answers your phone.</h1>
          <p>
            Create an agent from one short form, get a phone number, call it from this page, and
            watch it book an appointment on the built-in calendar. No keys needed. Everything here
            is simulated.
          </p>
          <ol className="flow">
            <li><b>1</b> Business form</li>
            <li><b>2</b> Agent is built</li>
            <li><b>3</b> Get a number</li>
            <li><b>4</b> Test call books a slot</li>
          </ol>
        </section>

        {canUse && business && !editing && (
          <nav className="workspace-nav" aria-label="Workspace sections">
            <a href="#overview">Overview</a>
            <a href="#agent">AI agent</a>
            <a href="#phone">Phone number</a>
            <a href="#calls">Calls</a>
            <a href="#bookings">Bookings</a>
            <a href="#integrations">Integrations</a>
          </nav>
        )}

        {error && (
          <div className="alert" role="alert">
            {error}
          </div>
        )}

        {canUse && business && !editing && (
          <section className="overview-panel" id="overview" aria-label="Business overview">
            <div className="overview-heading">
              <div>
                <div className="kicker">Workspace overview</div>
                <h2>{business.name}</h2>
                <p>{business.type || "Business workspace"} · Your AI receptionist at a glance</p>
              </div>
              <span className="status-pill"><span /> Agent workspace active</span>
            </div>
            <div className="metric-grid">
              <article className="metric-card">
                <span className="metric-label">Phone number</span>
                <strong>{number ? number.display : "Not connected"}</strong>
                <small>{number ? "Demo number connected" : "Choose a number to continue"}</small>
              </article>
              <article className="metric-card">
                <span className="metric-label">Bookings</span>
                <strong>{state.bookings.length}</strong>
                <small>Appointments on your calendar</small>
              </article>
              <article className="metric-card">
                <span className="metric-label">Completed calls</span>
                <strong>{ended.length}</strong>
                <small>Calls in your recent history</small>
              </article>
              <article className="metric-card">
                <span className="metric-label">Services configured</span>
                <strong>{business.services.length}</strong>
                <small>Services your agent can discuss</small>
              </article>
            </div>
          </section>
        )}

        {!canUse && <AuthCard initialMode={authStart} onAuthed={signedIn} onGuest={tryGuest} />}

        {canUse && profileOpen && account && (
          <ProfileCard
            key={account.id}
            account={account}
            onSaved={savedProfile}
            onClose={() => setShowProfile(false)}
          />
        )}

        {canUse && showForm && (
          <section className="card">
            <div className="kicker">Step 1 · Business profile</div>
            <h2>Tell us about your business</h2>
            <p className="lead">
              Ava is built from these answers. You never write a prompt. Only the business name,
              one service, the hours and one working day are needed.
            </p>
            <form className="biz-form" onSubmit={submitForm}>
              <div className="grid2">
                <label className="field">
                  <span>Business name</span>
                  <input value={form.name} onChange={set("name")} placeholder="Bloom Studio" maxLength={60} required />
                </label>
                <label className="field">
                  <span>Type of business</span>
                  <input value={form.type} onChange={set("type")} placeholder="Hair salon, dental clinic, plumber…" maxLength={40} />
                </label>
                <label className="field">
                  <span>Address or area</span>
                  <input value={form.address} onChange={set("address")} placeholder="14 George Street, New Brunswick, NJ" maxLength={120} />
                </label>
                <label className="field">
                  <span>Send callers to a person at</span>
                  <input value={form.transferPhone} onChange={set("transferPhone")} placeholder="732-555-0120 (optional)" inputMode="tel" />
                </label>
                <label className="field">
                  <span>Opens</span>
                  <input type="time" value={form.open} onChange={set("open")} required />
                </label>
                <label className="field">
                  <span>Closes</span>
                  <input type="time" value={form.close} onChange={set("close")} required />
                </label>
              </div>

              <div className="field">
                <span>Working days</span>
                <div className="chips">
                  {DAY_PICK.map(([label, val]) => (
                    <button
                      type="button"
                      key={val}
                      className={`chip ${form.days.includes(val) ? "on" : ""}`}
                      aria-pressed={form.days.includes(val)}
                      onClick={() => toggleDay(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <span>Services and prices</span>
                <div className="svc-rows">
                  {form.services.map((s, i) => (
                    <div className="svc-row" key={i}>
                      <input
                        aria-label={`Service ${i + 1} name`}
                        placeholder="Service name, for example Haircut"
                        value={s.name}
                        onChange={setService(i, "name")}
                        maxLength={40}
                      />
                      <input
                        aria-label={`Service ${i + 1} price in dollars`}
                        placeholder="$"
                        type="number"
                        min="0"
                        step="1"
                        value={s.price}
                        onChange={setService(i, "price")}
                      />
                      <input
                        aria-label={`Service ${i + 1} minutes`}
                        placeholder="min"
                        type="number"
                        min="5"
                        step="5"
                        value={s.minutes}
                        onChange={setService(i, "minutes")}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Remove service ${i + 1}`}
                        onClick={() => removeService(i)}
                        disabled={form.services.length === 1}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
                {form.services.length < 6 && (
                  <button type="button" className="btn ghost small" onClick={addService}>
                    + Add a service
                  </button>
                )}
              </div>

              <label className="field">
                <span>
                  Questions callers ask <em>(one per line: question - answer)</em>
                </span>
                <textarea
                  rows={3}
                  value={form.faqs}
                  onChange={set("faqs")}
                  placeholder="Do you take walk-ins? - Yes, when we have a free chair."
                  maxLength={1200}
                />
              </label>

              <div className="checks">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={form.aiDisclosure}
                    onChange={(e) => setForm((f) => ({ ...f, aiDisclosure: e.target.checked }))}
                  />
                  Say “this is an AI assistant” at the start
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={form.recordingLine}
                    onChange={(e) => setForm((f) => ({ ...f, recordingLine: e.target.checked }))}
                  />
                  Say “this call is recorded” at the start
                </label>
              </div>

              {editing && (
                <p className="hint">
                  Saving a new profile resets the number, the calendar and the calls for this demo.
                </p>
              )}

              <div className="form-actions">
                <button className="btn primary" type="submit" disabled={!!busy}>
                  {busy === "form" ? "Building your agent…" : "Create my agent"}
                </button>
                {!editing && (
                  <button
                    className="btn ghost"
                    type="button"
                    onClick={() => {
                      setForm(SAMPLE);
                      setError("");
                    }}
                  >
                    Fill sample business
                  </button>
                )}
                {editing && (
                  <button className="btn ghost" type="button" onClick={() => setEditing(false)}>
                    Cancel
                  </button>
                )}
              </div>
            </form>
          </section>
        )}

        {canUse && business && !editing && agent && (
          <section className="card" id="agent">
            <div className="card-head">
              <div>
                <div className="kicker">Step 2 · Agent</div>
                <h2>
                  {agent.assistantName} is ready for {business.name}
                </h2>
              </div>
              <button className="btn ghost small" onClick={startEdit}>
                Edit business
              </button>
            </div>
            <div className="agent-grid">
              <div>
                <div className="label">First thing callers hear</div>
                <blockquote className="greeting">“{agent.greeting}”</blockquote>
                <div className="facts">
                  <span>
                    <b>Knows</b> {business.services.length} service{business.services.length === 1 ? "" : "s"} ·{" "}
                    {business.faqs.length} answer{business.faqs.length === 1 ? "" : "s"} · hours
                    {business.address ? " · address" : ""}
                  </span>
                  <span>
                    <b>Books</b> {business.open}–{business.close} on {business.days.map((d) => DAY_NAMES[d]).join(", ")}
                  </span>
                </div>
              </div>
              <div>
                <div className="label">Tools {agent.assistantName} can use</div>
                <ul className="tools">
                  {agent.tools.map((t) => (
                    <li key={t.name}>
                      <code>{t.name}</code> {t.what}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <details className="prompt-box">
              <summary>See what Ringline wrote for you (you never write a prompt)</summary>
              <pre>{agent.prompt}</pre>
            </details>
          </section>
        )}

        {canUse && business && !editing && (
          <section className="card" id="phone">
            <div className="kicker">Step 3 · Phone number</div>
            <h2>{number ? `Your number: ${number.display}` : "Get a phone number for your agent"}</h2>
            {!number ? (
              <>
                <p className="lead">
                  Pick an area. Ringline buys a number and connects it to{" "}
                  {agent?.assistantName || "your agent"}. In this demo the numbers are made up and
                  no real calls arrive.
                </p>
                <div className="number-row">
                  <label className="field inline">
                    <span>Area code</span>
                    <select value={area} onChange={(e) => setArea(e.target.value)}>
                      {state.areas.map((a) => (
                        <option key={a.code} value={a.code}>
                          ({a.code}) {a.city}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button className="btn primary" onClick={findNumbers} disabled={!!busy}>
                    {busy === "numbers" ? "Looking…" : "Find numbers"}
                  </button>
                </div>
                {numbers && (
                  <ul className="number-list">
                    {numbers.map((n) => (
                      <li key={n.e164}>
                        <span className="num">{n.display}</span>
                        <span className="muted">{n.city}</span>
                        <button className="btn small primary" onClick={() => claim(n.e164)} disabled={!!busy}>
                          {busy === "claim" ? "Getting…" : "Get this number"}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <div className="claimed">
                <div className="big-number">{number.display}</div>
                <div className="claimed-meta">
                  <span className="demo-badge small">Demo number</span>
                  {number.city} · connected to {agent?.assistantName || "your agent"}
                </div>
                <p className="hint">
                  Live mode: Ringline buys this number from Telnyx and points it to the voice agent
                  (Retell AI or Vapi). The owner never touches a developer tool.
                </p>
              </div>
            )}
          </section>
        )}

        {canUse && business && !editing && number && (
          <>
            <div className="two-col">
              <section className="card call-card" id="calls">
                <div className="kicker">Step 4 · Test call</div>
                <h2>{active ? "On a call" : "Call your agent"}</h2>

                {!active ? (
                  <>
                    <p className="lead">
                      Start a test call from this page. You play the caller: type what you would say
                      on the phone, or click “Speak” and talk into your microphone. Turn on “Hear{" "}
                      {agent?.assistantName || "Ava"}” to listen in the browser.
                    </p>
                    <div className="call-actions">
                      <button className="btn primary" onClick={startCall} disabled={!!busy}>
                        {busy === "call" ? "Connecting…" : "Start test call"}
                      </button>
                      <label className="check small">
                        <input type="checkbox" checked={speakOn} onChange={(e) => setSpeakOn(e.target.checked)} />
                        Hear {agent?.assistantName || "Ava"}
                      </label>
                    </div>
                    {lastEnded && (
                      <div className="last-summary">
                        <span className="label">Last call · {lastEnded.id}</span>
                        <p>{lastEnded.summary}</p>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div className="call-bar">
                      <span className="live-dot" aria-hidden="true" />
                      <span>
                        Caller {active.from} → {active.to}
                      </span>
                      <button className="btn danger small" type="button" onClick={endCall} disabled={!!busy}>
                        {busy === "end" ? "Ending…" : "End call"}
                      </button>
                    </div>
                    <div className="transcript" aria-live="polite">
                      {active.turns.map((turn, i) => (
                        <div key={i} className={`bubble ${turn.role}`}>
                          <span className="who">{turn.role === "agent" ? agent?.assistantName || "Ava" : "Caller"}</span>
                          <span className="said">{turn.text}</span>
                        </div>
                      ))}
                      {thinking && (
                        <div className="bubble agent typing">
                          <span className="who">{agent?.assistantName || "Ava"}</span>
                          <span className="said">…</span>
                        </div>
                      )}
                      <div ref={bottomRef} />
                    </div>
                    {active.toolCalls.length > 0 && (
                      <div className="action-log">
                        <span className="label">Agent actions</span>
                        {active.toolCalls.map((tc, i) => (
                          <span key={i} className="tool-chip">
                            <code>{tc.name}</code> {tc.result}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="quick">
                      {callChips.map((c) => (
                        <button key={c} className="chip" onClick={() => send(c)} disabled={thinking}>
                          {c}
                        </button>
                      ))}
                    </div>
                    <form
                      className="call-input"
                      onSubmit={(e) => {
                        e.preventDefault();
                        send();
                      }}
                    >
                      <input
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        placeholder={listenOn ? "Listening… speak now" : "Type what the caller says…"}
                        aria-label="What the caller says"
                        maxLength={300}
                      />
                      <button
                        type="button"
                        className={`btn ghost ${listenOn ? "mic-on" : ""}`}
                        onClick={toggleListen}
                        disabled={thinking}
                        aria-pressed={listenOn}
                        title={
                          canListen
                            ? "Let Ava hear the caller through the microphone"
                            : "This browser cannot listen to speech"
                        }
                      >
                        {listening ? "Listening…" : listenOn ? "Mic on" : "Speak"}
                      </button>
                      <button className="btn primary" type="submit" disabled={thinking || !text.trim()}>
                        Send
                      </button>
                    </form>
                    <p className="hint">
                      {canListen
                        ? "Speak uses your microphone. The browser turns your words into text (Chrome and Edge use Google's speech service). Say one short line at a time."
                        : "This browser cannot hear speech. Use Chrome, Edge or Safari to speak, or type the caller's words."}
                    </p>
                  </>
                )}
              </section>

              <section className="card calendar-card" id="bookings">
                <div className="card-head">
                  <div>
                    <div className="kicker">Built-in calendar</div>
                    <h2>Next 7 days</h2>
                  </div>
                  <span className="muted small">
                    {state.bookings.length} booking{state.bookings.length === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="cal">
                  {week.map((day) => {
                    const closed = !business.days.includes(day.weekday);
                    const list = state.bookings
                      .filter((b) => b.day === day.key)
                      .sort((a, b) => new Date(a.start) - new Date(b.start));
                    return (
                      <div
                        key={day.key}
                        className={`cal-day ${day.key === state.today ? "today" : ""} ${closed ? "closed" : ""}`}
                      >
                        <div className="cal-head">
                          <b>{capital(day.label)}</b>
                          <span>{closed ? "Closed" : `${business.open}–${business.close}`}</span>
                        </div>
                        {list.length === 0 ? (
                          <div className="cal-empty">{closed ? "—" : "No bookings"}</div>
                        ) : (
                          list.map((b) => (
                            <div key={b.id} className="booking">
                              <div className="b-time">{b.timeLabel}</div>
                              <div className="b-svc">{b.service}</div>
                              <div className="b-meta">
                                {b.callerName} · ${b.price}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    );
                  })}
                </div>
                <p className="hint">
                  Ava checks this calendar before she offers a time. Booked slots are blocked at once.
                </p>
              </section>
            </div>

            {ended.length > 0 && (
              <section className="card" id="call-history">
                <div className="kicker">Call history</div>
                <h2>Past calls</h2>
                <ul className="calls">
                  {ended.map((c) => (
                    <li key={c.id}>
                      <div className="call-row">
                        <b>{c.id}</b>
                        <span className="muted">
                          {c.from} → {c.to}
                        </span>
                        <span>{c.summary}</span>
                      </div>
                      <details>
                        <summary>Transcript and agent actions</summary>
                        <ul className="mini-transcript">
                          {c.turns.map((t, i) => (
                            <li key={i}>
                              <b>{t.role === "agent" ? agent?.assistantName || "Ava" : "Caller"}:</b> {t.text}
                            </li>
                          ))}
                        </ul>
                        {c.toolCalls.length > 0 && (
                          <div className="action-log">
                            {c.toolCalls.map((tc, i) => (
                              <span key={i} className="tool-chip">
                                <code>{tc.name}</code> {tc.result}
                              </span>
                            ))}
                          </div>
                        )}
                      </details>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}

        {canUse && business && !editing && (
          <div id="integrations">
            <CrmCard
              key={`${account?.id || "guest"}-${business.createdAt || ""}`}
              state={state}
              baseUrl={baseUrl}
              onState={setState}
              onError={setError}
            />
          </div>
        )}

        <footer className="foot">
          <span>Ringline demo · no keys, no cost · numbers and calls are simulated</span>
          <span>
            {state?.ai?.enabled
              ? "Ava uses rules for bookings and an AI model for open questions."
              : "Ava is rule based in this demo. Live voice uses Retell AI or Vapi."}
          </span>
        </footer>
      </main>
    </div>
  );
}
