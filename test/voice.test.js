import test from "node:test";
import assert from "node:assert/strict";
import {
  applyRetellEvent,
  buildRetellAgentPayload,
  buildRetellLlmPayload,
  connectVoice,
  createRetellClient,
  findAccountByAgentId,
  findAccountByToolSecret,
  publicVoice,
  retellConfig,
  runTool,
  signRetellSignature,
  verifyRetellSignature,
} from "../voice.js";

// Monday 28 Dec 2026, 10:00 local time.
const MON = new Date(2026, 11, 28, 10, 0, 0);
// Tuesday 29 Dec 2026, 09:00 local time.
const TUE = new Date(2026, 11, 29, 9, 0, 0);

function makeDb() {
  return {
    business: {
      id: "biz-1",
      name: "Bloom Studio",
      type: "Hair salon",
      address: "14 George Street, New Brunswick, NJ",
      open: "09:00",
      close: "18:00",
      days: [1, 2, 3, 4, 5, 6],
      services: [
        { name: "Haircut", price: 35, minutes: 30 },
        { name: "Hair colour", price: 95, minutes: 90 },
      ],
      faqs: [{ q: "Do you take walk-ins?", a: "Yes." }],
      transferPhone: "+17325550120",
      aiDisclosure: true,
      recordingLine: true,
    },
    bookings: [],
    calls: [],
    voice: null,
    seq: { booking: 0, contact: 0, webhook: 0, delivery: 0, event: 0 },
  };
}

function rtCall(extra = {}) {
  return {
    call_id: "call_abc123456",
    agent_id: "agent_test1",
    from_number: "+12015550188",
    to_number: "+12015550100",
    direction: "inbound",
    start_timestamp: TUE.getTime(),
    ...extra,
  };
}

test("retellConfig is null with no key, and reads the optional settings", () => {
  assert.equal(retellConfig({}), null);
  const c = retellConfig({
    RETELL_API_KEY: "key_test",
    RETELL_FROM_NUMBER: "+1 201 555 0100",
    RINGLINE_PUBLIC_URL: "https://example.com/",
  });
  assert.equal(c.key, "key_test");
  assert.equal(c.fromNumber, "+12015550100");
  assert.equal(c.publicUrl, "https://example.com");
  assert.equal(c.baseUrl, "https://api.retellai.com");
});

test("publicVoice shows Live or Demo and never leaks the secret", () => {
  const db = makeDb();
  const cfg = { configured: true, fromNumber: "+12015550100" };
  assert.equal(publicVoice(db, null).configured, false);
  assert.equal(publicVoice(db, cfg).connected, false);
  db.voice = { llmId: "llm_1", agentId: "agent_1", toolSecret: "supersecret", updatedAt: "2026-12-30T00:00:00.000Z" };
  const pub = publicVoice(db, cfg);
  assert.equal(pub.connected, true);
  assert.equal(pub.numberDisplay, "+1 (201) 555-0100");
  assert.equal(JSON.stringify(pub).includes("supersecret"), false);
  assert.equal(JSON.stringify(pub).includes("agent_1"), false);
});

test("Retell signature: valid passes; wrong key, changed body, old stamp and junk fail", () => {
  const key = "key_test";
  const body = JSON.stringify({ event: "call_ended", call: { call_id: "x" } });
  const now = Date.now();
  const sig = signRetellSignature(body, key, now);
  assert.equal(verifyRetellSignature(body, key, sig, now + 1000), true);
  assert.equal(verifyRetellSignature(body, "other_key", sig, now + 1000), false);
  assert.equal(verifyRetellSignature(body + " ", key, sig, now + 1000), false);
  assert.equal(verifyRetellSignature(body, key, sig, now + 6 * 60 * 1000), false);
  assert.equal(verifyRetellSignature(body, key, "", now), false);
  assert.equal(verifyRetellSignature(body, key, "v=123,d=zz", now), false);
  assert.equal(verifyRetellSignature(body, "", sig, now), false);
});

test("LLM payload: prompt, greeting and tools come from the business form", () => {
  const business = makeDb().business;
  const out = buildRetellLlmPayload(business, "https://x.test/tools/sec");
  assert.match(out.general_prompt, /Bloom Studio/);
  assert.match(out.general_prompt, /check_slots/);
  assert.match(out.begin_message, /Thanks for calling Bloom Studio/);
  assert.match(out.begin_message, /AI assistant/);
  assert.equal(out.start_speaker, "agent");
  const names = out.general_tools.map((t) => t.name);
  assert.deepEqual(names, ["check_slots", "book_slot", "take_message", "transfer_call"]);
  const check = out.general_tools[0];
  assert.equal(check.type, "custom");
  assert.equal(check.url, "https://x.test/tools/sec/check_slots");
  assert.deepEqual(check.parameters.required, ["service"]);
  const book = out.general_tools[1];
  assert.equal(book.url, "https://x.test/tools/sec/book_slot");
  assert.deepEqual(book.parameters.required, ["service", "day", "time", "name"]);
  const transfer = out.general_tools[3];
  assert.equal(transfer.type, "transfer_call");
  assert.equal(transfer.transfer_destination.number, "+17325550120");

  const noTransfer = buildRetellLlmPayload({ ...business, transferPhone: null }, "https://x.test/tools/sec");
  assert.equal(noTransfer.general_tools.some((t) => t.name === "transfer_call"), false);
});

test("agent payload: response engine, voice and webhook", () => {
  const out = buildRetellAgentPayload({
    llmId: "llm_1",
    agentName: "Ringline: Bloom Studio",
    webhookUrl: "https://x.test/api/voice/retell/webhook",
    voiceId: "retell-Cimo",
  });
  assert.deepEqual(out.response_engine, { type: "retell-llm", llm_id: "llm_1" });
  assert.equal(out.voice_id, "retell-Cimo");
  assert.equal(out.webhook_url, "https://x.test/api/voice/retell/webhook");
  assert.deepEqual(out.webhook_events, ["call_started", "call_ended", "call_analyzed"]);
});

test("connectVoice creates the LLM then the agent; a second connect updates both", async () => {
  const calls = [];
  const client = {
    async createLlm(p) {
      calls.push(["createLlm", p]);
      return { llm_id: "llm_1" };
    },
    async updateLlm(id, p) {
      calls.push(["updateLlm", id, p]);
      return {};
    },
    async createAgent(p) {
      calls.push(["createAgent", p]);
      return { agent_id: "agent_1" };
    },
    async updateAgent(id, p) {
      calls.push(["updateAgent", id, p]);
      return {};
    },
  };
  const cfg = { publicUrl: "https://x.test", voiceId: "retell-Cimo", key: "k", baseUrl: "https://api.test" };
  const db = makeDb();
  const v1 = await connectVoice({ client, db, business: db.business, config: cfg, now: MON });
  assert.equal(v1.llmId, "llm_1");
  assert.equal(v1.agentId, "agent_1");
  assert.equal(typeof v1.toolSecret, "string");
  assert.equal(v1.toolSecret.length, 48);
  assert.equal(calls[0][0], "createLlm");
  assert.equal(calls[1][0], "createAgent");
  assert.equal(calls[1][1].response_engine.llm_id, "llm_1");

  calls.length = 0;
  const v2 = await connectVoice({ client, db, business: db.business, config: cfg, now: TUE });
  assert.equal(v2.llmId, "llm_1");
  assert.equal(v2.agentId, "agent_1");
  assert.equal(v2.toolSecret, v1.toolSecret);
  assert.deepEqual(calls.map((c) => c[0]), ["updateLlm", "updateAgent"]);
  assert.equal(calls[0][1], "llm_1");
  assert.equal(calls[1][1], "agent_1");
});

test("connectVoice keeps the old link when Retell fails", async () => {
  const client = {
    async createLlm() {
      throw new Error("POST /create-retell-llm failed (401): bad key");
    },
  };
  const db = makeDb();
  const cfg = { publicUrl: "https://x.test", voiceId: "v", key: "k", baseUrl: "https://api.test" };
  await assert.rejects(() => connectVoice({ client, db, business: db.business, config: cfg }), /401/);
  assert.equal(db.voice, null);
});

test("Retell client sends the API key and a clear error on failure", async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url, opts });
    if (url.endsWith("/v2/create-phone-call") && JSON.parse(opts.body).fail) {
      return { ok: false, status: 400, text: async () => JSON.stringify({ message: "KYC is required" }) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ call_id: "c1" }) };
  };
  const client = createRetellClient({ key: "k", baseUrl: "https://api.test" }, fetchImpl);
  const out = await client.createPhoneCall({ from_number: "+1", to_number: "+2" });
  assert.equal(out.call_id, "c1");
  assert.equal(seen[0].url, "https://api.test/v2/create-phone-call");
  assert.equal(seen[0].opts.headers.Authorization, "Bearer k");
  await assert.rejects(() => client.createPhoneCall({ fail: true }), /400.*KYC is required/);
});

test("check_slots returns open times for a day, and the next open times for a closed day", () => {
  const db = makeDb();
  const out = runTool(db, "check_slots", { service: "Haircut", day: "2026-12-29" }, rtCall(), TUE);
  assert.equal(out.ok, true);
  assert.equal(out.service, "Haircut");
  assert.equal(out.day, "2026-12-29");
  assert.equal(out.sameDay[0].label, "Tue 29 Dec at 9:30 AM");
  assert.equal(out.sameDay[0].time, "9:30 AM");
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].toolCalls[0].name, "check_slots");

  // Sunday: closed, so the next open times come back.
  const sun = runTool(db, "check_slots", { service: "haircut", day: "2026-12-27" }, rtCall(), MON);
  assert.equal(sun.ok, true);
  assert.equal(sun.sameDay.length, 0);
  assert.match(sun.note, /No open times on Sun 27 Dec/);
  assert.ok(sun.nextOpen.length > 0);

  // Unknown service: list the choices.
  const bad = runTool(db, "check_slots", { service: "Massage" }, rtCall(), MON);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.services, ["Haircut", "Hair colour"]);
});

test("book_slot books an open time and appears on the Ringline calendar", () => {
  const db = makeDb();
  const out = runTool(
    db,
    "book_slot",
    { service: "Haircut", day: "2026-12-29", time: "10:00 AM", name: "Sam Lee", phone: "201-555-0101" },
    rtCall(),
    TUE
  );
  assert.equal(out.ok, true);
  assert.equal(out.booking.id, "bk-1");
  assert.equal(out.booking.service, "Haircut");
  assert.equal(out.booking.timeLabel, "10:00 AM – 10:30 AM");
  assert.equal(db.bookings.length, 1);
  assert.equal(db.bookings[0].callerName, "Sam Lee");
  assert.equal(db.bookings[0].callerPhone, "+12015550101");
  assert.equal(db.bookings[0].callId, db.calls[0].id);
  assert.equal(db.calls[0].booking.service, "Haircut");
  assert.equal(db.calls[0].toolCalls[0].result, "booked bk-1: Tue 29 Dec at 10:00 AM");
});

test("book_slot refuses a taken time and offers other times (double-booking rule)", () => {
  const db = makeDb();
  const first = runTool(
    db,
    "book_slot",
    { service: "Haircut", day: "2026-12-29", time: "10:00 AM", name: "Sam Lee" },
    rtCall(),
    TUE
  );
  assert.equal(first.ok, true);
  // A second caller asks for the same time.
  const second = runTool(
    db,
    "book_slot",
    { service: "Haircut", day: "2026-12-29", time: "10:00 AM", name: "Pat Kim" },
    rtCall({ call_id: "call_second01" }),
    TUE
  );
  assert.equal(second.ok, false);
  assert.match(second.error, /taken/);
  assert.ok(second.alternatives.length > 0);
  assert.equal(second.alternatives.some((s) => s.time === "10:00 AM"), false);
  assert.equal(db.bookings.length, 1);

  // 9:30 AM would overlap the 10:00 haircut too.
  const overlap = runTool(
    db,
    "book_slot",
    { service: "Hair colour", day: "2026-12-29", time: "9:30 AM", name: "Pat Kim" },
    rtCall({ call_id: "call_third001" }),
    TUE
  );
  assert.equal(overlap.ok, false);
  assert.equal(db.bookings.length, 1);
});

test("book_slot is idempotent: a repeated request from the same call makes one booking", () => {
  const db = makeDb();
  const args = { service: "Haircut", day: "2026-12-29", time: "11:00 AM", name: "Sam Lee" };
  const a = runTool(db, "book_slot", args, rtCall(), TUE);
  const b = runTool(db, "book_slot", args, rtCall(), TUE);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(b.alreadyBooked, true);
  assert.equal(b.booking.id, a.booking.id);
  assert.equal(db.bookings.length, 1);
});

test("book_slot refuses a closed day, a past time and bad input", () => {
  const db = makeDb();
  const sunday = runTool(db, "book_slot", { service: "Haircut", day: "2026-12-27", time: "10:00 AM", name: "Sam" }, rtCall(), MON);
  assert.equal(sunday.ok, false);
  assert.match(sunday.error, /closed/);
  const tooSoon = runTool(db, "book_slot", { service: "Haircut", day: "2026-12-29", time: "9:00 AM", name: "Sam" }, rtCall(), new Date(2026, 11, 29, 9, 0, 0));
  assert.equal(tooSoon.ok, false);
  assert.match(tooSoon.error, /too soon|passed/);
  const outside = runTool(db, "book_slot", { service: "Haircut", day: "2026-12-29", time: "11:45 AM", name: "Sam" }, rtCall(), TUE);
  assert.equal(outside.ok, false);
  const noName = runTool(db, "book_slot", { service: "Haircut", day: "2026-12-29", time: "11:00 AM" }, rtCall(), TUE);
  assert.equal(noName.ok, false);
  const noDay = runTool(db, "book_slot", { service: "Haircut", time: "11:00 AM", name: "Sam" }, rtCall(), TUE);
  assert.equal(noDay.ok, false);
  const badDay = runTool(db, "book_slot", { service: "Haircut", day: "2026-02-31", time: "11:00 AM", name: "Sam" }, rtCall(), TUE);
  assert.equal(badDay.ok, false);
  assert.equal(db.bookings.length, 0);
});

test("take_message saves the caller's name, phone and note on the call", () => {
  const db = makeDb();
  const out = runTool(db, "take_message", { name: "Pat Kim", phone: "201-555-0101", note: "Ask about colour price" }, rtCall(), TUE);
  assert.equal(out.ok, true);
  assert.equal(out.saved, true);
  assert.deepEqual(db.calls[0].message, { name: "Pat Kim", phone: "+12015550101", reason: "Ask about colour price" });
  const noPhone = runTool(db, "take_message", { name: "Pat Kim", note: "Call back" }, rtCall(), TUE);
  assert.equal(noPhone.ok, false);
});

test("webhook: call_started creates the call once, call_ended saves it, call_analyzed adds the summary", () => {
  const db = makeDb();
  const start = applyRetellEvent(db, "call_started", rtCall(), TUE);
  assert.equal(start.handled, true);
  assert.equal(start.changed, true);
  assert.deepEqual(start.events.map((e) => e.type), ["call.started"]);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].status, "active");
  assert.equal(db.calls[0].live, true);
  assert.equal(db.calls[0].from, "+1 (201) 555-0188");

  const dup = applyRetellEvent(db, "call_started", rtCall(), TUE);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.events.length, 0);
  assert.equal(db.calls.length, 1);

  const endedCall = rtCall({
    end_timestamp: TUE.getTime() + 95000,
    duration_ms: 95000,
    disconnection_reason: "user_hangup",
    recording_url: "https://rec.test/call.mp3",
    transcript_object: [
      { role: "agent", content: "Thanks for calling Bloom Studio." },
      { role: "user", content: "Book a haircut at 10." },
      { role: "agent", content: "Booked for 10 AM." },
    ],
    call_analysis: { call_summary: "Booked a haircut for Sam at 10 AM." },
  });
  const ended = applyRetellEvent(db, "call_ended", endedCall, TUE);
  assert.equal(ended.changed, true);
  assert.deepEqual(ended.events.map((e) => e.type), ["call.ended"]);
  const rec = db.calls[0];
  assert.equal(rec.status, "ended");
  assert.equal(rec.durationMs, 95000);
  assert.equal(rec.recordingUrl, "https://rec.test/call.mp3");
  assert.equal(rec.summary, "Booked a haircut for Sam at 10 AM.");
  assert.deepEqual(rec.turns.map((t) => t.role), ["agent", "caller", "agent"]);
  assert.equal(ended.events[0].data.callId, rec.id);

  const endedAgain = applyRetellEvent(db, "call_ended", endedCall, TUE);
  assert.equal(endedAgain.duplicate, true);
  assert.equal(endedAgain.events.length, 0);

  const analyzed = applyRetellEvent(
    db,
    "call_analyzed",
    rtCall({ ...endedCall, call_analysis: { call_summary: "Final summary." } }),
    TUE
  );
  assert.equal(analyzed.handled, true);
  assert.equal(db.calls[0].summary, "Final summary.");
  assert.equal(db.calls.length, 1);
});

test("webhook: a call without a Retell summary gets a plain Ringline summary", () => {
  const db = makeDb();
  db.calls.push({
    id: "rt-call_abc12",
    retellCallId: "call_abc123456",
    live: true,
    from: "+1 (201) 555-0188",
    to: "",
    status: "active",
    startedAt: TUE.toISOString(),
    endedAt: null,
    turns: [],
    toolCalls: [],
    summary: "",
    booking: { service: "Haircut", price: 35, start: "2026-12-29T15:00:00.000Z", name: "Sam Lee" },
    message: null,
    transferred: false,
  });
  const out = applyRetellEvent(db, "call_ended", rtCall({ end_timestamp: TUE.getTime() + 5000 }), TUE);
  assert.equal(out.events[0].data.summary.includes("Appointment booked: Haircut for Sam"), true);
});

test("account lookup: tool secret and agent id find the right account only", () => {
  const store = { byId: new Map() };
  const a = { id: 1, data: { voice: { toolSecret: "sec_a", agentId: "agent_a" } } };
  const b = { id: 2, data: { voice: { toolSecret: "sec_b", agentId: "agent_b" } } };
  const c = { id: 3, data: {} };
  store.byId.set(1, a).set(2, b).set(3, c);
  assert.equal(findAccountByToolSecret(store, "sec_b"), b);
  assert.equal(findAccountByToolSecret(store, "sec_x"), null);
  assert.equal(findAccountByToolSecret(store, ""), null);
  assert.equal(findAccountByAgentId(store, "agent_a"), a);
  assert.equal(findAccountByAgentId(store, "agent_x"), null);
  assert.equal(findAccountByAgentId(store, null), null);
});
