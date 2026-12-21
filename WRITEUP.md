# GoStudio Agent: write-up

## The user problems I focused on
1. **People can't write prompts.** They type "a logo for my café" and get something generic. Good results need the details a creative director would add.
2. **Iterating is painful.** Regenerating from scratch loses what you liked. Users want "same thing, but warmer".
3. **People think in examples.** "Like this photo, but…" is how non-experts describe what they want.
4. **Paid generation needs trust.** Users need to know what they spent and that a failed run doesn't cost them. The business needs credits that can't be faked.

## What I built and why
- **The agent asks before guessing, but only when it matters.** I didn't put a separate "prompt-enhancer" LLM in front of fal. The fal Agent already writes prompts and can ask structured questions, so a second model would only duplicate it and add a key, a bill and code. Instead I wrote one skill (`gostudio-director`) that sets the rules:
  - at most 3 multiple-choice questions, always with a "You decide" option
  - expand the request into a detailed prompt
  - for edits, change only what was asked
  - use only the six models GoStudio's key allows, and default to one image

  In the first live test, *"A cozy coffee shop logo, minimal and warm"* became a 90-word prompt with palette, composition and "no text, no gradients…" constraints. Showing **"Prompt used"** teaches users what a good prompt looks like.
- **Feedback loop.** Every result has **Edit this**. It passes that exact result back to the agent as a reference (`fal.input_artifact`) in the same conversation, so context and identity carry over.
- **References.** Uploaded photos go to fal storage so the agent can read them, and image links are passed through. V1 is image-only because the provided key has no video models. Video is first on the V2 list, and the chat, progress card and player already handle it.
- **Fewer questions, faster first tries.** Format chips set the aspect ratio up front, and one-click recipes rerun a saved instruction. Recipes live in our database, not as fal skills, because fal skills are shared by the whole account, and one key serves every user.
- **History and Library.** Every chat, prompt and result is saved. Files are copied into private storage and served through short-lived signed links, so history doesn't depend on fal URLs.
- **Credits and security.**
  - Users can only read their own rows (RLS) and can't write any table.
  - Credits change only in server-only database functions, through an append-only ledger with idempotency keys.
  - Only a signed Stripe webhook adds paid credits.
  - Every id from the browser is checked against the signed-in user, because one fal key holds every user's data.

  An automated test suite runs these attacks against the real schema.

## Trade-offs and what I learned
- **fal prices a run about a minute after it ends.** I first planned to charge when a task finished, but the live test showed `usage` empty and the cost "settling". So tasks now *hold* credits up front, and a cron job charges the exact cost once fal reports it. Users see the cost appear a minute later, and they pay only what fal actually charged, so a run that fails early costs nothing. Deleting a chat waits until it's billed, which closes the "generate, then delete" loophole.
- **One stack, one deploy.** A Cloudflare Worker serves both the API and the React app, with Supabase for auth, database and storage. It's small enough to explain line by line (about 1,500 lines of app code).
- **Alpha SDK surprises.** The SDK's types lacked a field the API returns (`pricingSettling`), and the exact model prompt isn't in the agent's activity log. I got it from fal's request log instead.

## Left for Version 2
Video and reference-video remakes → Google sign-in → model picker → editable plan cards → projects with shared memory → audio and 3D → sharing. Each was cut so that the core flow (type → questions → result → refine) works and fails gracefully for a first-time user.
