# Ringline

**Tell us about your business. Get a phone agent that answers calls and books jobs.**

**Try it live:** https://ringline-spq9.onrender.com

Ringline is a voice agent product for business owners, not developers. One short form builds the agent. The owner picks a phone number, the agent answers calls, books appointments on a built-in calendar, and the owner sees every transcript and every action.

This repository is the **first demo**. It runs in demo mode with no keys and no cost.

![Ringline demo: a test call books a slot on the built-in calendar](docs/screenshot.avif)

## What the demo does (4 steps, one page)

1. **Business profile** — a short form: name, type, address, hours, working days, services with prices and minutes, common questions and answers, an optional number for "talk to a person", and two legal switches ("say it is an AI assistant", "say the call is recorded"). You never write a prompt: Ringline builds the greeting, the tools and the prompt from the form.
2. **Agent is ready** — shows the greeting callers hear, what the agent knows, the 4 tools it can use, and the generated prompt behind a "see what we wrote" link.
3. **Get a phone number** — pick an area code, see available numbers, claim one for the business.
4. **Test call + calendar** — start a test call in the browser and play the caller. The agent greets with the legal lines, answers questions from the form, checks open slots, asks for a name, books the slot, and the booking appears on the built-in calendar at once. Every tool call is shown. End the call to get a summary; past calls keep the transcript.

Try the quick chips: "Book a haircut", "What are your hours?", "How much is a haircut?", "Can I talk to a person?".

**Caller voice:** in a test call, click **Speak** and talk into your microphone. The browser turns your words into text and the call goes on as usual. Ava speaks her reply if "Hear Ava" is on, then the mic opens again for the next line. Click **Mic on** to stop. Speak needs Chrome, Edge or Safari; other browsers show a note and you type instead.

**Accounts and profiles:** the page opens on a sign-up screen (name, email, password). After sign-up the owner sets up their own profile: full name, business name, role, phone and city. Each account keeps its own business, number, calendar, calls, API keys and webhooks, so signing in on another browser brings the same data back. The top bar shows Profile (edit details, change password) and Sign out. A visitor can still click **Try the demo without an account**; if they sign up later, that demo moves into the new account. In demo mode accounts live in memory and reset on restart, and passwords are stored only as salted hashes.

**CRM API and webhooks:** in the **Connect your CRM** card on the page, create an API key and add a webhook URL. Another app can then read bookings, calls and messages, add contacts, and book times with the key, and Ringline sends a signed webhook to your URL when a booking, call, message or contact changes. Full guide with curl examples: [`docs/API.md`](docs/API.md).

## Quick start

```bash
npm install
npm run build
npm start          # http://localhost:3000
```

For development with hot reload, run `npm run dev:server` and `npm run dev:web` in two terminals (Vite proxies `/api` to port 3000).

## Put it online (Render)

The repo has a `render.yaml` blueprint, so Render can build and start the app with one click. No keys are needed.

1. Push this repo to GitHub (public).
2. Sign in at [render.com](https://dashboard.render.com) with GitHub.
3. Click **New → Blueprint**, pick this repo, and click **Apply**. Render reads `render.yaml` and creates a web service named `ringline`.
4. When the deploy is green, Render gives a public link, for example `https://ringline-spq9.onrender.com` (the name gets a short code if `ringline` is taken).

Manual setup works too: **New → Web Service**, runtime Node, build command `npm install --include=dev && npm run build`, start command `npm start`, health check path `/api/health`, plan Free. (`--include=dev` keeps `vite` installed for the build when `NODE_ENV=production`.)

Each visitor gets their own demo, so a shared link works for many people at the same time. State is kept in memory per visitor for 24 hours and resets when the server restarts.

The Free plan sleeps after 15 minutes with no visitors and wakes in about a minute. The first visit after a quiet time is slow. Free instance hours are 750 per month per workspace.

## Keep accounts after a restart (Supabase, optional)

With no keys, accounts live in memory and reset on restart. To keep them, connect a free Supabase project:

1. Make a project at [supabase.com](https://supabase.com) (free plan, no card).
2. Open **SQL Editor**, paste all of [`supabase-schema.sql`](supabase-schema.sql), and click **Run**. It makes two tables: `accounts` and `auth_tokens`. Row Level Security is on, with no public rules, so only your server can read or write.
3. In Supabase, open **Project Settings → API Keys** and copy the **Project URL** and the **secret key** (starts with `sb_secret_`).
4. On Render, open the **ringline** service, click **Environment**, and add:
   - `SUPABASE_URL` — the Project URL
   - `SUPABASE_SERVICE_ROLE_KEY` — the secret key
5. Save. Render restarts the app.

How it works:

- At startup Ringline loads every account and sign-in token into memory. On every change to a signed-in account (profile, password, business, number, bookings, calls, keys, webhooks, CRM API writes) it saves that account back to Supabase, one save at a time per account.
- Sign-in tokens are saved only as SHA-256 hashes, never as the raw value. A sign-out removes the token from the database too.
- Browser demos for visitors without an account still live in memory only. So do API rate limits and delivery state.
- Supabase talks through the REST API with plain `fetch`, so no new package is needed.
- The secret key bypasses Row Level Security. Keep it in Render only; never put it in the browser, GitHub or chat.

`GET /api/health` shows which storage is active: `{ "ok": true, "storage": "supabase", "storageConfigured": true, "storageReady": true, "savedAt": "…", "storageError": null, "accounts": 3 }`. In memory mode it shows `"storage": "memory"`. If the keys are set but the tables are missing, `storageReady` is `false` and `storageError` shows the Supabase message.

## Health check

`GET /api/health` returns `{ "ok": true, ... }`. Render uses it to check the app is up.

Tests (agent engine, calendar rules, AI answers, CRM API, webhooks and accounts):

```bash
npm test
```

## Demo mode vs live mode

| Part | In this demo | In live mode |
|---|---|---|
| Phone number | Made-up 555-01xx number | Telnyx API buys and assigns a number |
| Calls | Caller types in the browser | Telnyx line → Retell AI or Vapi |
| Voice | Browser speech (optional: "Hear Ava" reads replies, "Speak" hears the caller) | Voice platform |
| Agent brain | Rule-based engine reading the form, plus a free AI model for open questions if a key is set | LLM with the generated prompt |
| Calendar | Built-in, in memory | Built-in, then Google Calendar / Calendly |
| Messages taken | Saved on the call | Saved + follow-up scheduler |

The demo needs no API keys, so by default the agent is **rule based on purpose**. It handles a clear set of intents: book, price, hours, address, FAQ, talk to a person, take a message, greeting, bye. In live mode the same agent config (greeting, prompt, tools, rules) goes to the voice platform. The form, calendar, transcripts and API stay the same.

## Free AI answers (optional)

By default the agent needs no key. You can add one free AI key so Ava answers open questions (anything the rules do not cover).

1. Get a free key from Google AI Studio: https://aistudio.google.com/apikey (no card needed). The free tier may use your prompts to improve Google products, so do not put private data in the demo.
2. On Render: open the **ringline** service, click **Environment**, add `AI_API_KEY` with your key, and save. Render restarts the app.
3. In a test call, ask something the form does not cover, for example "Do you sell gift cards?". With the key, Ava answers in one or two short sentences from the business profile. Without the key, or if the AI call fails, Ava asks for a message as before.

| Variable | Default | Notes |
|---|---|---|
| `AI_API_KEY` | (none) | Turns AI answers on. With no key, the demo stays rule based and makes no outside calls |
| `AI_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta/openai` | Any OpenAI-compatible API. For Groq use `https://api.groq.com/openai/v1` |
| `AI_MODEL` | `gemini-3.8-flash` | One model, or up to 20 separated by commas. Ringline tries them in order. For the Groq free tier use `openai/gpt-oss-120b` |

Groq's free plan has a small daily limit (about 100 requests a day, no card). Google's free limits are shown in AI Studio.

BazaarLink (https://bazaarlink.ai/free) works too: set `AI_BASE_URL` to `https://api.bazaarlink.ai/v1` and `AI_MODEL` to `auto:free` (BazaarLink picks a free model), or to one free model such as `qwen/qwen3.7-flash`, `deepseek/deepseek-flash-free` or `nvidia/nemotron-3.5-lightning-free`. Get the key at https://bazaarlink.ai/keys. No card is needed. Its free models share 10 requests a minute and 60 units a day per account.

To keep answers working when one model hits its limit or fails, give a list in order: `AI_MODEL` = `qwen/qwen3.7-flash,deepseek/deepseek-flash-free,nvidia/nemotron-3.5-lightning-free`. Ringline asks the first model. If it errors, is slow, or has no free units left, Ringline asks the next one. If every model fails, Ava takes a message as before. Each model gets about 6 seconds, and the whole list has 15 seconds, so one slow model cannot hold up the call. The call record keeps the result for each model it tried in `aiTry` (for example `timeout`, `HTTP 429`, `ok`); check it in `/api/state` when AI answers do not show.

OpenRouter (https://openrouter.ai/keys) works too: set `AI_BASE_URL` to `https://openrouter.ai/api/v1` and `AI_MODEL` to free ids that end in `:free`. These were the 14 free ids on 28 Dec 2026, in a good order (best for short answers first; `nvidia/nemotron-3-ultra-550b-a55b:free` gave HTTP 404 on a live check and was removed):

```
nvidia/nemotron-3.5-lightning:free,z-ai/glm-5.3:free,google/gemma-4-31b-it:free,google/gemma-4-26b-a4b-it:free,prime-intellect/intellect-4:free,particle-ai/particle-1:free,nvidia/nemotron-3.5-super-vl:free,~z-ai/glm-latest:free,recursive/flint-v1.1:free,~recursive/flint-latest:free,nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free,scaledown/toolcall:free,liquid/lfm-3-1.7b:free
```

`openrouter/free` lets OpenRouter pick a free model. With no credit, free ids allow 20 requests a minute and 50 a day. Failed tries count toward the daily 50 too, so put the best models first and keep the list short (2 or 3 ids).

Many free models think before they answer, and the thinking uses the same `max_tokens` budget as the answer. Ringline sends `max_tokens: 500` (a ceiling, not a spend) and, for OpenRouter addresses, `reasoning: { effort: "none", exclude: true }`, so the model gives a short answer instead of an empty one. A 200 reply with no text shows as `empty reply` in `aiTry`. The free list changes, so check https://openrouter.ai/models?max_price=0. One list uses one provider, because `AI_BASE_URL` is one address.

The AI only answers questions. Bookings, prices, hours, the calendar and the tools stay on the rules, so the model cannot make up a booking or a time. The AI gets the same prompt Ringline builds from the form, and the last few lines of the call.

## Tools the agent can use

- `check_slots` — open times from the built-in calendar (respects hours, working days, past time and other bookings)
- `book_slot` — books a free time; blocked if the slot was just taken
- `take_message` — saves name and phone for a callback
- `transfer_call` — sends the caller to the owner's number when they ask for a person

Every tool call is logged on the call.

## How the parts fit

| File | What it holds |
|---|---|
| `server.js` | Express 5 API, in-memory store with optional Supabase saves, serves the built page |
| `accounts.js` | Accounts: sign up, sign in, sign-in tokens, each account's own profile, password change |
| `supabase.js` | Saves accounts and tokens to Supabase (REST, plain `fetch`); off when keys are missing |
| `supabase-schema.sql` | The two Supabase tables and their private-access settings; paste once in the SQL Editor |
| `agent.js` | Agent config (greeting, prompt, rules), calendar slots, the rule-based conversation, call summary |
| `ai.js` | Optional AI answers for open questions (OpenAI-compatible API; off when no key; tries a list of models in order) |
| `crm.js` | CRM layer: API keys, contacts, bookings from outside, webhooks (signing, delivery, retries) |
| `src/App.jsx` | The one-page app: top bar, hero, business form, agent card, number picker, test call, calendar, call history |
| `src/Accounts.jsx` | Sign-up and sign-in card, and the account's own profile card (details and password change) |
| `src/CrmCard.jsx` | "Connect your CRM" card: API keys, webhooks and recent deliveries |
| `src/App.css` | Plain CSS |
| `test/agent.test.js` | Node tests for the engine, slot rules and AI answers |
| `test/crm.test.js` | Node tests for contacts, API bookings, signatures and webhook delivery |
| `test/accounts.test.js` | Node tests for sign up, sign in, tokens, profile and password change |
| `test/supabase.test.js` | Node tests for saving and loading accounts and tokens with a fake Supabase |
| `docs/API.md` | API and webhook guide for developers (auth, endpoints, events, signature check, curl examples) |

## API

- `GET /api/state` — everything the page needs (includes `account` when signed in)
- `POST /api/auth/signup` — `{ name, email, password }`; makes an account and signs in
- `POST /api/auth/login` — `{ email, password }`; signs in
- `POST /api/auth/logout` — signs out and clears the cookie
- `GET /api/auth/me` — the signed-in account, or `null`
- `PATCH /api/account/profile` — save name, phone, company, role, city
- `POST /api/account/password` — `{ current, next }`; changes the password
- `POST /api/business` — validate the form, create the business and agent config
- `GET /api/numbers?area=201` — available demo numbers for an area
- `POST /api/numbers/claim` — assign a number to the business
- `POST /api/calls` — start a test call, returns the greeting
- `POST /api/calls/:id/messages` — one caller line, returns the agent reply and tool calls
- `POST /api/calls/:id/end` — end the call and write the summary
- `POST /api/reset` — wipe and start again
- `POST /api/keys`, `GET /api/keys`, `DELETE /api/keys/:id` — API keys for the CRM API
- `POST /api/webhooks`, `GET /api/webhooks`, `POST /api/webhooks/:id/test`, `DELETE /api/webhooks/:id` — webhooks

CRM API (send `Authorization: Bearer rl_…`):

- `GET /api/v1/me` — business, number and agent name
- `GET /api/v1/contacts`, `POST /api/v1/contacts` (upsert by phone or email), `GET /api/v1/contacts/:id`, `PATCH /api/v1/contacts/:id`
- `GET /api/v1/bookings?from=&to=&status=`, `POST /api/v1/bookings`, `GET /api/v1/bookings/:id`, `PATCH /api/v1/bookings/:id` (`{ "status": "cancelled" }`)
- `GET /api/v1/calls?limit=20`, `GET /api/v1/calls/:id`
- `GET /api/v1/messages`

Webhook events: `call.started`, `call.ended`, `booking.created`, `booking.cancelled`, `message.taken`, `contact.created`, `contact.updated`. Each webhook POST carries `X-Ringline-Event`, `X-Ringline-Delivery` and `X-Ringline-Signature: sha256=<hmac of the raw body>`. A failed delivery is tried once more. Webhooks go only to public addresses. API limit: 120 requests a minute per key.

Each visitor has their own demo. The page sends an `x-ringline-session` header (or the `rl_sid` cookie) to pick the demo state. A signed-in account keeps the sign-in token in an HttpOnly `rl_auth` cookie (7 days) and uses its own data instead of the browser demo. A password needs 8 characters or more. A new signup moves the visitor's current demo (business, number, keys) into the account. `POST /api/reset` clears the demo but keeps the account and profile.

## Limits (on purpose, for v1)

- No real calls, SMS, WhatsApp, web chat or email yet.
- No Google Calendar, Calendly or CRM connectors yet.
- Accounts are saved to Supabase only when the keys are set; with no keys they live in memory and a restart wipes them. No email check, no password reset by email and no billing yet. Visitor demos (no account) and API rate limits are always in memory. The server keeps the newest 500 demos and 500 accounts and drops the oldest.
- The demo reserves the fictional 555-01xx range for numbers. Never use real phone numbers in examples.
- Legal lines: the agent says it is an AI assistant and that the call is recorded when the boxes are on. Keep them on for real calls in places that require it.
- No medical or legal advice and no payments by phone.

## Licence

MIT. See [LICENSE](LICENSE).

---

Built by [Elisha Enaruvbe](https://github.com/elinas0).
