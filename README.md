# GoStudio Agent

Describe an image in your own words. An agent built on the **fal Agent SDK** asks what
it needs, writes a detailed prompt and makes it. Then you keep refining the result in plain words.

**Live link:** https://gostudio-agent.rushil-cv26.workers.dev · **Demo video:** https://youtu.be/E8t1joH9dBw · **Write-up:** [WRITEUP.md](WRITEUP.md)

## Version 1 (shipped)
- **Sign up with email and password.** Supabase Auth emails a confirmation link, and the account works only after it's clicked. A Turnstile captcha keeps bots out. New users get 100 credits.
- **Agentic chat.** The agent's work streams in live with a progress card. It asks short multiple-choice questions only when a request is vague, then writes a detailed prompt itself. **"Prompt used"** under every result shows exactly what it sent to the model.
- **Images in the thread**, with **Download** and **Edit this**. "Edit this" makes that result the reference for your next message (e.g. "make the sky purple"), and you can repeat it as often as you like.
- **References:** attach your own photos (📎) or paste an image link, and say what to make or change.
- **Six models, one default:** the agent uses only the models on GoStudio's key: Nano Banana 2.1 (default) and GPT Image 2 for new images and edits, FLUX dev and schnell for photoreal and quick drafts. A skill rule plus a preferred-model setting keep it on them.
- **Format chips:** Square, Story 9:16, Wide 16:9 or Classic 4:3 above the message box, sent to the agent as the aspect ratio. Auto lets the agent decide.
- **One-click recipes:** four built-in ones (studio product shot, story version, warmer and brighter, turn into a poster), and you can save your own instruction and rerun it on any new idea or photo.
- **History:** every chat is saved (reopen, continue, delete), and the **Library** shows everything you made or uploaded. Files are copied into our own private storage.
- **Credits that can't be forged:** held before a task, charged at the real fal cost once fal prices it, with the rest refunded. You can buy more with Stripe Checkout (test mode).

## Version 2 (next, in priority order)
1. **Video generation and "make one like this" from a reference video:** the most-asked creative format. It's cut only because the provided key has no video models; the chat, progress card and player already handle video.
2. **Google sign-in:** one click instead of a password (needs a Google Cloud OAuth client).
3. **Model picker:** gives power users control. V1 lets the agent choose, which is simpler for beginners.
4. **Editable plan cards:** approve a multi-image batch step by step before paying for it.
5. **Projects with shared memory:** keep a brand kit or character consistent across chats.
6. **Audio and 3D generation:** the agent supports them; they need a key with those models.
7. **Share a chat with a reviewer** (`conversations.sharing`).

## How it works
```
Browser (React)  ──login token──▶  Cloudflare Worker (Hono)  ──FAL_KEY──▶  fal Agent (6 image models, skills)
      │  reads own rows (RLS)            │ verifies JWT · checks every id belongs to the user
      ▼                                  │ holds/settles credits · copies media · Stripe webhook
   Supabase (Auth · Postgres+RLS · private Storage)  ◀── service role ──┘   cron (every minute): settle costs, close stale tasks
```
- **No second "prompt LLM".** The fal Agent already writes prompts and asks questions. Our skill [`skills/gostudio-director`](skills/gostudio-director/SKILL.md) tells it *how*: at most 3 questions, only when they matter, plus edits that change only what was asked.
- **One fal key holds every user's chats**, so the browser never sees it. Every id the browser sends is checked against our database for that user.
- **Credits:** 1 credit = 1 US cent of fal cost × 1.25. fal reports cost about a minute after a run finishes, so a task holds credits first and the cron job settles the exact amount later.

| Folder | What's inside |
|---|---|
| `server/` | `index.ts` routes · `agent.ts` fal Agent logic · `auth.ts` JWT check · `billing.ts` Stripe · `env.ts` clients |
| `web/` | `Login` · `App` (shell) · `Chat` (composer, format chips) · `cards` (turn, questions, results) · `Recipes` · `Library` · `Logo` · `api` (fetch + SSE) |
| `supabase/migrations/` | tables, RLS, credit functions (`001`), storage + late settlement (`002`), recipes (`003`) |
| `skills/`, `scripts/` | our agent skill, and the script that installs it plus the open-source skills |
| `test/` | attacks on the database rules and the Stripe signature check |

## Setup
1. **Install dependencies:** run `npm install` (Node 22.22+).
2. **fal:** use the provided key (or your own, created with the **AGENT** preset and some credit). It goes only in `.dev.vars` locally and in a Worker secret in production. It is never committed and never sent to the browser.
3. **Supabase:** create a project. In the **SQL Editor**, run `supabase/migrations/001_init.sql`, `002_storage_and_settlement.sql` and `003_recipes.sql`, in that order.
   - Authentication → URL Configuration: set the Site URL to your app URL, and add `<app URL>/**` to Redirect URLs.
   - Authentication → Sign In / Providers: enable **Email** with **Confirm email** on.
   - For a public deploy, set up **custom SMTP** (the free Supabase mailer sends only a few emails per hour), and turn on **CAPTCHA protection → Turnstile**.
4. **Environment variables:**
   - `.dev.vars` (server secrets; see `.dev.vars.example`): `FAL_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and optionally `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`.
   - `.env` (public browser config; see `.env.example`): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and optionally `VITE_TURNSTILE_SITE_KEY`.
5. **Skills:** run `npm run install-skills` to install our skill and the open-source skills into the fal account.
6. **Run locally:** `npm run dev` serves the app at http://localhost:5173.
   - The every-minute background job (cost settlement, finishing runs nobody was watching) doesn't run on its own in local dev. Trigger it with `curl http://localhost:5173/cdn-cgi/handler/scheduled`. On Cloudflare it runs automatically.
7. **Test:** `npm test` runs the security tests against a local Postgres (`TEST_PG_URL`, default `postgres://localhost/postgres`).
8. **Deploy to Cloudflare Workers:**
   - `npx wrangler login`
   - `npx wrangler secret put FAL_KEY`, then the same for `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (and the two Stripe secrets if used).
   - `npm run deploy`. It builds with the `VITE_` values from `.env` (they're public) and prints the app URL (`https://gostudio-agent.<your-subdomain>.workers.dev`).
   - In Supabase → Authentication → URL Configuration, set the Site URL to that app URL and add `<app URL>/**` to Redirect URLs, so confirmation links open the live app.
   - `npm run preview` runs the production build locally with the real security headers, before you deploy.
   - In Stripe (test mode), add a webhook to `<app URL>/api/billing/webhook` for `checkout.session.completed`.

## Security summary
- **Login tokens** are verified on every API call against Supabase's public keys (ES256 JWKS).
- **Row-Level Security:** browsers can only read their own rows and cannot write any table.
- **Credits** change only inside server-only Postgres functions. Every change goes into an append-only ledger with unique keys, so nothing can be replayed. Only a Stripe-signed webhook adds paid credits.
- **One running task per user** (enforced by a unique index), plus rate limits, upload type and size limits, and only fal-hosted URLs are fetched server-side.
- **Secrets** live only in Worker secrets. There's a strict CSP and HSTS, and errors never leak internals.

## Open-source skills used
| Skill | Source | License |
|---|---|---|
| ecommerce-product-photography | [fal-ai-community/skills](https://github.com/fal-ai-community/skills) | MIT |
| image | [smixs/visual-skills](https://github.com/smixs/visual-skills) by Serge Shima | CC-BY-4.0 |

fal's built-in skills (photo editing and others) stay on as well. Video skills were dropped because the key has no video models.
