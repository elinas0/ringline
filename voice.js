// Ringline voice layer (Retell AI).
// Turns the Ringline business form into a Retell agent, checks Retell webhook
// signatures, and runs the tools Retell calls during a live phone call.
// Uses plain fetch and Node crypto, like the other Ringline modules.
// With no RETELL_API_KEY, Ringline stays in demo mode and makes no network calls.

import crypto from "node:crypto";
import {
  addDays,
  dayKey,
  fmtDay,
  fmtPhone,
  fmtTime,
  nextSlots,
  normalizePhone,
  parseHm,
  parseTime,
  slotsForDay,
  startOfDay,
  summarizeCall,
  buildAgentConfig,
} from "./agent.js";

export const TOOL_NAMES = ["check_slots", "book_slot", "take_message"];
const SIG_MAX_AGE_MS = 5 * 60 * 1000;
const DEFAULT_PUBLIC_URL = "https://ringline-spq9.onrender.com";
const DEFAULT_VOICE_ID = "retell-Cimo";

// ---------- config ----------

// Read RETELL_API_KEY from the environment. Returns null when it is not set.
export function retellConfig(env = process.env) {
  const key = String(env.RETELL_API_KEY || "").trim();
  if (!key) return null;
  return {
    key,
    baseUrl: String(env.RETELL_BASE_URL || "https://api.retellai.com").replace(/\/+$/, ""),
    voiceId: String(env.RETELL_VOICE_ID || DEFAULT_VOICE_ID).trim(),
    publicUrl: String(env.RINGLINE_PUBLIC_URL || DEFAULT_PUBLIC_URL).replace(/\/+$/, ""),
    fromNumber: normalizePhone(env.RETELL_FROM_NUMBER) || null,
  };
}

// What the page may see about real calls. Never includes the key, the agent id or the tool secret.
export function publicVoice(db, config) {
  const v = db?.voice || null;
  const from = config?.fromNumber || null;
  return {
    configured: !!config,
    connected: !!(v && v.agentId && v.llmId),
    updatedAt: v?.updatedAt || null,
    number: from,
    numberDisplay: from ? fmtPhone(from) : null,
  };
}

// ---------- signature check ----------
// X-Retell-Signature: v=<unix ms>,d=<hex hmac>. HMAC-SHA256(raw body + timestamp, api key).

export function signRetellSignature(rawBody, apiKey, atMs = Date.now()) {
  const v = String(atMs);
  const d = crypto.createHmac("sha256", String(apiKey)).update(String(rawBody) + v).digest("hex");
  return `v=${v},d=${d}`;
}

export function verifyRetellSignature(rawBody, apiKey, signature, nowMs = Date.now()) {
  if (!apiKey || typeof signature !== "string") return false;
  const m = /^v=(\d+),d=([0-9a-f]{64})$/.exec(signature.trim());
  if (!m) return false;
  const ts = Number(m[1]);
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > SIG_MAX_AGE_MS) return false;
  const expect = crypto.createHmac("sha256", String(apiKey)).update(String(rawBody ?? "") + m[1]).digest();
  const got = Buffer.from(m[2], "hex");
  return expect.length === got.length && crypto.timingSafeEqual(expect, got);
}

// ---------- Retell API client ----------

export function createRetellClient(config, fetchImpl = fetch) {
  async function call(method, path, body) {
    const res = await fetchImpl(`${config.baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${config.key}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const detail = (data && (data.message || data.error || data.detail)) || text.slice(0, 200);
      throw new Error(`${method} ${path} failed (${res.status})${detail ? `: ${detail}` : ""}`);
    }
    return data || {};
  }
  return {
    createLlm: (payload) => call("POST", "/create-retell-llm", payload),
    updateLlm: (llmId, payload) => call("PATCH", `/update-retell-llm/${encodeURIComponent(llmId)}`, payload),
    createAgent: (payload) => call("POST", "/create-agent", payload),
    updateAgent: (agentId, payload) => call("PATCH", `/update-agent/${encodeURIComponent(agentId)}`, payload),
    createPhoneCall: (payload) => call("POST", "/v2/create-phone-call", payload),
  };
}

// ---------- agent payloads built from the Ringline business form ----------

export function buildRetellLlmPayload(business, toolBase) {
  const cfg = buildAgentConfig(business);
  const prompt = [
    cfg.prompt,
    "",
    "LIVE CALL NOTES",
    "- The caller is on a real phone call. Keep answers short and clear, one or two sentences.",
    "- Before you offer any time, call check_slots. Never make up an open time.",
    "- For check_slots and book_slot, pass the service name exactly as listed in the profile.",
    "- Pass the day as YYYY-MM-DD and the time as hh:mm AM/PM, for example 2:00 PM.",
    "- When book_slot returns ok:false, do not say the booking is done. Offer the open times it returns.",
    "- After a booking or a message, confirm the details back to the caller once.",
  ].join("\n");

  const tools = [
    {
      type: "custom",
      name: "check_slots",
      description:
        "Look up open appointment times on the business calendar. Call this before you offer any time to the caller.",
      url: `${toolBase}/check_slots`,
      speak_during_execution: true,
      speak_after_execution: true,
      parameters: {
        type: "object",
        properties: {
          service: { type: "string", description: "Service name exactly as listed, for example Haircut." },
          day: { type: "string", description: "Day to check as YYYY-MM-DD. Leave out to get the next open times." },
        },
        required: ["service"],
      },
    },
    {
      type: "custom",
      name: "book_slot",
      description:
        "Book an open appointment time. Call this only after the caller picks a time from check_slots and gives a name.",
      url: `${toolBase}/book_slot`,
      speak_during_execution: true,
      speak_after_execution: true,
      parameters: {
        type: "object",
        properties: {
          service: { type: "string", description: "Service name exactly as listed, for example Haircut." },
          day: { type: "string", description: "Day of the booking as YYYY-MM-DD." },
          time: { type: "string", description: "Start time, for example 2:00 PM." },
          name: { type: "string", description: "Caller's name for the booking." },
          phone: { type: "string", description: "Caller's phone number, if given." },
        },
        required: ["service", "day", "time", "name"],
      },
    },
    {
      type: "custom",
      name: "take_message",
      description:
        "Save a message for the team to call the caller back. Use this when the caller asks for a person and no transfer is possible, or wants a callback.",
      url: `${toolBase}/take_message`,
      speak_during_execution: true,
      speak_after_execution: true,
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Caller's name." },
          phone: { type: "string", description: "Best phone number for the callback." },
          note: { type: "string", description: "What the caller needs, in one short line." },
        },
        required: ["name", "phone", "note"],
      },
    },
  ];

  if (business.transferPhone) {
    tools.push({
      type: "transfer_call",
      name: "transfer_call",
      description: "Transfer the caller to a person at the business when the caller asks for a person.",
      transfer_destination: { type: "predefined", number: business.transferPhone },
      transfer_option: { type: "cold_transfer" },
      speak_during_execution: true,
      execution_message_type: "static_text",
      execution_message_description: "One moment. I will connect you to a person.",
    });
  }

  return {
    general_prompt: prompt,
    begin_message: cfg.greeting,
    start_speaker: "agent",
    general_tools: tools,
  };
}

export function buildRetellAgentPayload({ llmId, agentName, webhookUrl, voiceId }) {
  return {
    response_engine: { type: "retell-llm", llm_id: llmId },
    voice_id: voiceId,
    agent_name: agentName,
    webhook_url: webhookUrl,
    webhook_events: ["call_started", "call_ended", "call_analyzed"],
    webhook_timeout_ms: 10000,
  };
}

// Create or update the Retell agent for this account. Keeps the old agent if Retell fails.
export async function connectVoice({ client, db, business, config, now = new Date() }) {
  const prev = db.voice || {};
  const toolSecret = prev.toolSecret || crypto.randomBytes(24).toString("hex");
  const toolBase = `${config.publicUrl}/api/voice/retell/tools/${toolSecret}`;
  const llmPayload = buildRetellLlmPayload(business, toolBase);
  const agentName = `Ringline: ${String(business.name || "Business").slice(0, 40)}`;
  const webhookUrl = `${config.publicUrl}/api/voice/retell/webhook`;

  let llmId = prev.llmId || null;
  let agentId = prev.agentId || null;

  if (llmId) await client.updateLlm(llmId, llmPayload);
  else {
    const llm = await client.createLlm(llmPayload);
    llmId = llm.llm_id;
    if (!llmId) throw new Error("Retell did not return an llm_id.");
  }

  const agentPayload = buildRetellAgentPayload({ llmId, agentName, webhookUrl, voiceId: config.voiceId });
  if (agentId) await client.updateAgent(agentId, agentPayload);
  else {
    const agent = await client.createAgent(agentPayload);
    agentId = agent.agent_id;
    if (!agentId) throw new Error("Retell did not return an agent_id.");
  }

  const iso = now.toISOString();
  db.voice = {
    llmId,
    agentId,
    toolSecret,
    connectedAt: prev.connectedAt || iso,
    updatedAt: iso,
  };
  return db.voice;
}

// ---------- live call records ----------

function cleanText(value, max = 80) {
  return String(value ?? "").trim().slice(0, max);
}

function publicBooking(b) {
  return {
    id: b.id,
    service: b.service,
    price: b.price,
    minutes: b.minutes,
    start: b.start,
    end: b.end,
    day: b.day,
    timeLabel: b.timeLabel,
    name: b.callerName,
  };
}

// Find or create the Ringline call record for a Retell call_id.
export function ensureLiveCall(db, rtCall, now = new Date()) {
  const callId = rtCall && rtCall.call_id;
  if (!callId) return null;
  let rec = db.calls.find((c) => c.retellCallId === callId);
  if (rec) return rec;
  const startedMs = Number(rtCall.start_timestamp);
  const started = Number.isFinite(startedMs) && startedMs > 0 ? new Date(startedMs) : now;
  const endedMs = Number(rtCall.end_timestamp);
  const ended = Number.isFinite(endedMs) && endedMs > 0 ? new Date(endedMs) : null;
  rec = {
    id: `rt-${String(callId).slice(0, 10)}`,
    retellCallId: callId,
    live: true,
    businessId: db.business?.id || null,
    from: rtCall.from_number ? fmtPhone(rtCall.from_number) || String(rtCall.from_number) : "Unknown caller",
    fromNumber: rtCall.from_number || null,
    to: rtCall.to_number ? fmtPhone(rtCall.to_number) || String(rtCall.to_number) : "",
    direction: rtCall.direction || "inbound",
    status: ended ? "ended" : "active",
    startedAt: started.toISOString(),
    endedAt: ended ? ended.toISOString() : null,
    turns: [],
    toolCalls: [],
    summary: "",
    booking: null,
    message: null,
    transferred: false,
    recordingUrl: null,
    durationMs: null,
    disconnectionReason: null,
  };
  db.calls.unshift(rec);
  return rec;
}

function minutesOf(d) {
  return d.getHours() * 60 + d.getMinutes();
}

function parseDateArg(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const dt = new Date(y, mo, d, 12, 0, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo || dt.getDate() !== d) return null;
  return dt;
}

function matchService(business, text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return null;
  let best = null;
  for (const s of business.services) {
    const name = s.name.toLowerCase();
    if (name === t) return s;
    if ((t.includes(name) || name.includes(t)) && (!best || name.length > best.name.length)) best = s;
  }
  if (best) return best;
  for (const s of business.services) {
    for (const w of s.name.toLowerCase().split(/\s+/)) {
      if (w.length >= 3 && t.includes(w) && (!best || w.length > best.name.length)) best = s;
    }
  }
  return best;
}

function slotLabels(slots) {
  return slots.map((s) => ({
    day: dayKey(s),
    time: fmtTime(minutesOf(s)),
    label: `${fmtDay(s)} at ${fmtTime(minutesOf(s))}`,
    start: s.toISOString(),
  }));
}

function openTimesFor(business, bookings, service, day, now) {
  if (day) {
    const same = slotsForDay(business, bookings, day, service.minutes, now);
    if (same.length) return { day: dayKey(day), sameDay: slotLabels(same).slice(0, 6) };
    return {
      day: null,
      sameDay: [],
      note: `No open times on ${fmtDay(day)}. These are the next open times.`,
      nextOpen: slotLabels(nextSlots(business, bookings, service.minutes, now, 3)),
    };
  }
  return { day: null, nextOpen: slotLabels(nextSlots(business, bookings, service.minutes, now, 3)) };
}

// Run one Ringline tool for a live Retell call. Returns the JSON Retell gives to the agent.
// retellCall is the call object Retell sends with the tool request.
export function runTool(db, toolName, args, retellCall, now = new Date()) {
  const business = db.business;
  const a = args && typeof args === "object" ? args : {};
  const rec = retellCall && retellCall.call_id ? ensureLiveCall(db, retellCall, now) : null;
  const callId = retellCall?.call_id || null;
  const record = (name, argSummary, result) => {
    if (rec) rec.toolCalls.push({ name, args: argSummary, result, at: now.toISOString() });
  };

  if (!business) return { ok: false, error: "The business profile is not ready yet." };

  if (toolName === "check_slots") {
    const service = matchService(business, a.service);
    if (!service) {
      return {
        ok: false,
        error: `Unknown service. Ask which service the caller wants. Choices: ${business.services.map((s) => s.name).join(", ")}.`,
        services: business.services.map((s) => s.name),
      };
    }
    const day = parseDateArg(a.day);
    const out = openTimesFor(business, db.bookings, service, day, now);
    const count = (out.sameDay || []).length || (out.nextOpen || []).length;
    record("check_slots", { service: service.name, day: a.day || null }, `${count} open time${count === 1 ? "" : "s"}`);
    return { ok: true, service: service.name, price: service.price, minutes: service.minutes, ...out };
  }

  if (toolName === "book_slot") {
    const service = matchService(business, a.service);
    if (!service) {
      return {
        ok: false,
        error: `Unknown service. Choices: ${business.services.map((s) => s.name).join(", ")}.`,
        services: business.services.map((s) => s.name),
      };
    }
    const name = cleanText(a.name, 60);
    if (!name) return { ok: false, error: "Ask the caller for a name for the booking." };
    const day = parseDateArg(a.day);
    if (!day) return { ok: false, error: "Ask the caller which day they want, as YYYY-MM-DD." };
    const open = parseHm(business.open);
    const close = parseHm(business.close);
    const time = parseTime(a.time, open ?? 9 * 60, close ?? 18 * 60);
    if (time == null) return { ok: false, error: "Ask the caller for a start time, for example 2:00 PM." };

    const start = new Date(day);
    start.setHours(Math.floor(time / 60), time % 60, 0, 0);
    const end = new Date(start.getTime() + service.minutes * 60000);

    // Idempotent: the same call asking again for the same slot gets the same booking, not a second one.
    if (callId) {
      const existing = db.bookings.find(
        (b) => b.retellCallId === callId && b.start === start.toISOString() && b.service === service.name
      );
      if (existing) {
        return { ok: true, alreadyBooked: true, booking: publicBooking(existing) };
      }
    }

    const why = [];
    if (!business.days.includes(day.getDay())) why.push(`we are closed on ${fmtDay(day)}`);
    if (open == null || close == null || open > close) why.push("the business hours are not set");
    else if (time < open || time + service.minutes > close) why.push(`${fmtTime(time)} is outside our hours`);

    const openNow = slotsForDay(business, db.bookings, day, service.minutes, now);
    const isOpen = openNow.some((s) => s.getTime() === start.getTime());
    if (!why.length && !isOpen) {
      if (start.getTime() < now.getTime() + 15 * 60000) why.push(`${fmtTime(time)} on ${fmtDay(day)} is too soon or has passed`);
      else why.push(`${fmtTime(time)} on ${fmtDay(day)} is taken or not a start time`);
    }

    if (why.length) {
      const alts = openNow.length ? openNow : nextSlots(business, db.bookings, service.minutes, now, 3);
      return {
        ok: false,
        error: `Sorry, ${why.join(" and ")}.`,
        alternatives: slotLabels(alts).slice(0, 3),
      };
    }

    const phone = normalizePhone(a.phone) || (retellCall?.from_number ? String(retellCall.from_number) : "") || "Caller";
    const booking = {
      id: `bk-${++db.seq.booking}`,
      businessId: business.id,
      service: service.name,
      price: service.price,
      minutes: service.minutes,
      start: start.toISOString(),
      end: end.toISOString(),
      day: dayKey(start),
      timeLabel: `${fmtTime(time)} – ${fmtTime(minutesOf(end))}`,
      callerName: name,
      callerPhone: phone,
      callId: rec ? rec.id : null,
      retellCallId: callId,
      source: "live_call",
      createdAt: now.toISOString(),
    };
    db.bookings.push(booking);
    if (rec) rec.booking = { service: booking.service, price: booking.price, start: booking.start, name: booking.callerName };
    record("book_slot", { service: service.name, start: `${fmtDay(start)} ${fmtTime(time)}`, name }, `booked ${booking.id}: ${fmtDay(start)} at ${fmtTime(time)}`);
    return { ok: true, booking: publicBooking(booking) };
  }

  if (toolName === "take_message") {
    const name = cleanText(a.name, 60);
    const rawPhone = cleanText(a.phone, 30);
    const phone = normalizePhone(rawPhone) || rawPhone;
    if (!name || !phone) return { ok: false, error: "Ask the caller for their name and a callback phone number." };
    const reason = cleanText(a.note || a.reason, 300);
    if (rec) rec.message = { name, phone, reason };
    record("take_message", { name, phone: fmtPhone(phone) || phone, reason }, "saved");
    return { ok: true, saved: true, name, phone: fmtPhone(phone) || phone };
  }

  return { ok: false, error: `Unknown tool: ${toolName}` };
}

// ---------- Retell call webhook ----------

function turnsFromCall(rtCall, rec) {
  const at = rec?.startedAt || new Date().toISOString();
  const list = Array.isArray(rtCall.transcript_object) ? rtCall.transcript_object : [];
  const turns = [];
  for (const item of list) {
    const role = item?.role;
    const text = cleanText(item?.content, 2000);
    if (!text) continue;
    if (role === "agent") turns.push({ role: "agent", text, at });
    else if (role === "user") turns.push({ role: "caller", text, at });
  }
  return turns.slice(0, 200);
}

// Apply a Retell webhook event to the account's data.
// Returns { handled, changed, duplicate, events } where events are CRM webhook events to send.
export function applyRetellEvent(db, event, rtCall, now = new Date()) {
  const events = [];
  const callId = rtCall && rtCall.call_id;
  if (!callId) return { handled: false, changed: false, duplicate: false, events };

  if (event === "call_started") {
    const existing = db.calls.find((c) => c.retellCallId === callId);
    if (existing) return { handled: true, changed: false, duplicate: true, events };
    const rec = ensureLiveCall(db, { ...rtCall, end_timestamp: undefined }, now);
    events.push({
      type: "call.started",
      data: { callId: rec.id, from: rec.from, to: rec.to, startedAt: rec.startedAt, live: true },
    });
    return { handled: true, changed: true, duplicate: false, events };
  }

  if (event === "call_ended") {
    const had = db.calls.find((c) => c.retellCallId === callId);
    const alreadyEnded = !!(had && had.endedAt);
    const rec = ensureLiveCall(db, rtCall, now);
    const startMs = Number(rtCall.start_timestamp);
    const endMs = Number(rtCall.end_timestamp);
    rec.status = "ended";
    rec.endedAt = Number.isFinite(endMs) && endMs > 0 ? new Date(endMs).toISOString() : now.toISOString();
    rec.durationMs = Number.isFinite(rtCall.duration_ms)
      ? rtCall.duration_ms
      : Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
        ? endMs - startMs
        : null;
    rec.disconnectionReason = rtCall.disconnection_reason || null;
    if (rtCall.recording_url) rec.recordingUrl = rtCall.recording_url;
    const turns = turnsFromCall(rtCall, rec);
    if (turns.length) rec.turns = turns;
    if (/transfer/i.test(String(rtCall.disconnection_reason || ""))) rec.transferred = true;
    if (rtCall.call_analysis?.call_summary) rec.summary = cleanText(rtCall.call_analysis.call_summary, 1000);
    if (!rec.summary) rec.summary = summarizeCall(rec);
    if (alreadyEnded) return { handled: true, changed: true, duplicate: true, events };
    events.push({
      type: "call.ended",
      data: {
        callId: rec.id,
        from: rec.from,
        to: rec.to,
        startedAt: rec.startedAt,
        endedAt: rec.endedAt,
        summary: rec.summary,
        booking: rec.booking,
        message: rec.message,
        transferred: rec.transferred,
        live: true,
      },
    });
    return { handled: true, changed: true, duplicate: false, events };
  }

  if (event === "call_analyzed") {
    const rec = ensureLiveCall(db, rtCall, now);
    let changed = false;
    if (rtCall.call_analysis?.call_summary) {
      rec.summary = cleanText(rtCall.call_analysis.call_summary, 1000);
      changed = true;
    }
    if (rtCall.recording_url && rec.recordingUrl !== rtCall.recording_url) {
      rec.recordingUrl = rtCall.recording_url;
      changed = true;
    }
    const turns = turnsFromCall(rtCall, rec);
    if (turns.length && rec.turns.length !== turns.length) {
      rec.turns = turns;
      changed = true;
    }
    return { handled: true, changed, duplicate: false, events };
  }

  return { handled: false, changed: false, duplicate: false, events };
}

// ---------- account lookup for public Retell callbacks ----------

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function findAccountByToolSecret(accounts, secret) {
  if (!secret) return null;
  for (const account of accounts.byId.values()) {
    const v = account.data?.voice;
    if (v?.toolSecret && safeEqual(v.toolSecret, secret)) return account;
  }
  return null;
}

export function findAccountByAgentId(accounts, agentId) {
  if (!agentId) return null;
  for (const account of accounts.byId.values()) {
    const v = account.data?.voice;
    if (v?.agentId && v.agentId === agentId) return account;
  }
  return null;
}

// Used by the page: is this date string a valid YYYY-MM-DD? (kept for tests and small helpers)
export function isDateKey(text) {
  return !!parseDateArg(text);
}

// Re-export a couple of date helpers so callers do not need to import agent.js too.
export { addDays, startOfDay };
