// The Worker: JSON API under /api (the React app is served as static assets by the same Worker),
// plus a cron job that settles credits and closes turns whose browser went away.
// Rule for every route: anything with an id is looked up together with the signed-in user's id.
import { isAgentTerminal, type AgentResponseView, type AgentInputContent } from "@fal-ai/client";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { abandonTurn, finishTurn, IMAGE_MODEL, MAX_HOLD, MIN_CREDITS, settleConversation, SKILLS, toView, type TurnView } from "./agent";
import { requireUser } from "./auth";
import { createCheckout, PACKS, verifyStripeSignature, type Pack } from "./billing";
import { adminDb, fal, falAgent, type Env } from "./env";

type App = { Bindings: Env; Variables: { userId: string } };
const app = new Hono<App>().basePath("/api");
app.use(secureHeaders());

// Stripe calls this, not a user, so it is registered before the login check. Its proof is the signature.
app.post("/billing/webhook", async (c) => {
  if (!c.env.STRIPE_WEBHOOK_SECRET) return c.json({ error: "Payments aren't set up yet." }, 503);
  const payload = await c.req.text();
  if (!(await verifyStripeSignature(c.env.STRIPE_WEBHOOK_SECRET, payload, c.req.header("stripe-signature") ?? "")))
    return c.json({ error: "Invalid signature" }, 400);
  const event = JSON.parse(payload);
  const s = event.data?.object;
  if (event.type === "checkout.session.completed" && s?.payment_status === "paid") {
    // Idempotent: a replayed event hits the ledger's unique (reason, ref) key and adds nothing.
    const { error } = await adminDb(c.env).rpc("add_purchase", { p_user: s.metadata.user_id, p_session: s.id, p_amount: Number(s.metadata.credits) });
    if (error) throw error; // 500 makes Stripe retry later
  }
  return c.json({ received: true });
});

app.use(requireUser);

// Fetch a row only if it belongs to the signed-in user. Someone else's id looks like "not found".
async function owned(c: Context<App>, table: "turns" | "conversations" | "recipes", id: string) {
  if (!z.uuid().safeParse(id).success) throw new HTTPException(404, { message: "Not found" });
  const { data } = await adminDb(c.env).from(table).select("*").eq("id", id).eq("user_id", c.var.userId).maybeSingle();
  if (!data) throw new HTTPException(404, { message: "Not found" });
  return data;
}

async function rateLimit(c: Context<App>) {
  if (!(await c.env.TURN_LIMITER.limit({ key: c.var.userId })).success)
    throw new HTTPException(429, { message: "Too many requests. Wait a minute and try again." });
}

const TurnBody = z.object({
  conversationId: z.uuid().optional(),
  text: z.string().trim().min(1).max(4000),
  refs: z.array(z.uuid()).max(5).default([]), // our asset ids: earlier results ("Edit this") or uploads
  aspect: z.enum(["1:1", "9:16", "16:9", "4:3"]).optional(), // the format chip; none = the agent decides
});

// Start a turn: hold credits, then hand the request to the fal Agent.
app.post("/turns", async (c) => {
  const body = TurnBody.parse(await c.req.json());
  const db = adminDb(c.env);
  const userId = c.var.userId;
  await rateLimit(c);

  // A turn still waiting on an answer is abandoned when the user moves on. A running one blocks.
  const { data: open } = await db.from("turns").select("*").eq("user_id", userId).in("status", ["running", "waiting"]).maybeSingle();
  if (open?.status === "running") throw new HTTPException(409, { message: "Wait for the current task to finish, or stop it." });
  if (open) await abandonTurn(c.env, open);

  const refs = body.refs.length
    ? (await db.from("assets").select("*").in("id", body.refs).eq("user_id", userId)).data ?? []
    : [];
  if (refs.length !== body.refs.length) throw new HTTPException(404, { message: "Attachment not found" });

  const convo = body.conversationId
    ? await owned(c, "conversations", body.conversationId)
    : (await db.from("conversations").insert({ user_id: userId, title: body.text.slice(0, 60) }).select().single()).data;

  const { data: turnId, error } = await db.rpc("start_turn", {
    p_user: userId, p_conversation: convo.id, p_prompt: body.text, p_min: MIN_CREDITS, p_max_hold: MAX_HOLD,
  });
  if (error) {
    if (error.message.includes("insufficient_credits")) throw new HTTPException(402, { message: "You're out of credits. Buy more to keep creating." });
    throw new HTTPException(409, { message: "Another task is already running." });
  }

  const content: AgentInputContent[] = [
    { type: "input_text", text: body.text },
    ...refs.map((a): AgentInputContent =>
      a.fal_artifact_id ? { type: "fal.input_artifact", artifact_id: a.fal_artifact_id }
      : a.mime?.startsWith("image/") ? { type: "input_image", image_url: a.url }
      : { type: "input_file", file_url: a.url, mime_type: a.mime }),
  ];
  try {
    const r = await falAgent(c.env).responses.create(
      {
        input: [{ role: "user", content }],
        ...(convo.fal_conversation_id ? { conversation: convo.fal_conversation_id } : {}),
        fal: {
          skills: SKILLS,
          on_ambiguity: "ask",
          generation_settings_overrides: {
            preferredModels: { "text-to-image": IMAGE_MODEL },
            ...(body.aspect ? { preferences: { aspect_ratio: body.aspect } } : {}),
          },
        },
      },
      { idempotencyKey: turnId }, // a retried request can't start (and bill) a second run
    );
    await db.from("turns").update({ fal_response_id: r.id }).eq("id", turnId);
    if (!convo.fal_conversation_id)
      await db.from("conversations").update({ fal_conversation_id: r.fal.conversation_id }).eq("id", convo.id);
  } catch (e) {
    // Nothing ran: give the hold back, and leave a readable note in the chat history.
    const message = "The AI service is unavailable right now. Nothing was charged. Please try again in a few minutes.";
    await db.rpc("settle_turn", { p_turn: turnId, p_cost: 0, p_status: "failed" });
    await db.from("turns").update({ view: { status: "failed", text: "", steps: [], media: [], error: message } }).eq("id", turnId);
    if (!body.conversationId) await db.from("conversations").delete().eq("id", convo.id); // don't leave an empty chat behind
    console.error(JSON.stringify({ at: "start", turn: turnId, error: String(e) }));
    throw new HTTPException(503, { message });
  }
  return c.json({ turnId, conversationId: convo.id }, 201);
});

// Live progress as Server-Sent Events. Each event is the whole current TurnView (replace, don't append).
// If the connection drops, the browser simply reconnects: the work keeps running on fal meanwhile.
app.get("/turns/:id/stream", async (c) => {
  const turn = await owned(c, "turns", c.req.param("id"));
  const agent = falAgent(c.env);
  return streamSSE(
    c,
    async (s) => {
      const send = (v: TurnView) => s.writeSSE({ event: "view", data: JSON.stringify(v) });
      // Saving the result must not depend on the browser staying connected: waitUntil keeps it running.
      const finish = (r: AgentResponseView) => {
        const done = finishTurn(c.env, turn, r);
        c.executionCtx.waitUntil(done);
        return done;
      };
      if (!["running", "waiting"].includes(turn.status) || !turn.fal_response_id)
        return send(turn.view ?? { status: turn.status, text: "", steps: [], media: [] });

      // Cloudflare closes connections that stay silent for 100 s; a slow run can be silent that long.
      const ping = setInterval(() => s.write(": keep-alive\n\n").catch(() => {}), 25_000);
      try {
        for await (const r of agent.responses.stream(turn.fal_response_id, { signal: c.req.raw.signal })) {
          if (isAgentTerminal(r)) return await send(await finish(r));
          const view = toView(r);
          await send(view);
          if (view.status === "waiting") {
            await adminDb(c.env).from("turns").update({ status: "waiting", view }).eq("id", turn.id);
            return; // the browser answers, then opens this stream again
          }
        }
        const r = await agent.responses.retrieve(turn.fal_response_id); // stream ended early: check once more
        if (isAgentTerminal(r)) await send(await finish(r));
      } finally {
        clearInterval(ping);
      }
    },
    async (e, s) => {
      console.error(JSON.stringify({ at: "stream", turn: turn.id, error: String(e) }));
      await s.writeSSE({ event: "fail", data: "Lost connection to the agent. Reconnecting…" });
    },
  );
});

const AnswerBody = z.object({
  requestId: z.string().min(1).max(200),
  answer: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("answers"),
      answers: z.array(z.object({
        question_id: z.string().min(1).max(200),
        selected_option_ids: z.array(z.string().max(200)).max(20),
        text: z.string().max(2000).optional(),
      })).min(1).max(20),
    }),
    z.object({ kind: z.literal("approval"), decision: z.enum(["approve", "reject"]) }),
  ]),
});

// Answer the agent's question (or approve a costly run), then the browser reopens the stream.
app.post("/turns/:id/answer", async (c) => {
  const turn = await owned(c, "turns", c.req.param("id"));
  if (turn.status !== "waiting") throw new HTTPException(409, { message: "This question was already answered." });
  const body = AnswerBody.parse(await c.req.json());
  await falAgent(c.env).responses.answer(
    turn.fal_response_id,
    { input_request_id: body.requestId, answer: body.answer },
    { idempotencyKey: `${turn.id}:${body.requestId}` },
  );
  await adminDb(c.env).from("turns").update({ status: "running" }).eq("id", turn.id).eq("status", "waiting");
  return c.json({ ok: true });
});

app.post("/turns/:id/cancel", async (c) => {
  const turn = await owned(c, "turns", c.req.param("id"));
  if (["running", "waiting"].includes(turn.status)) await abandonTurn(c.env, turn);
  return c.json({ ok: true });
});

// Upload a reference image. It goes to fal storage, so the agent can read it.
const UPLOAD_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const MAX_UPLOAD = 50 * 1024 * 1024;
app.post("/uploads", async (c) => {
  await rateLimit(c);
  if (Number(c.req.header("content-length") ?? 0) > MAX_UPLOAD + 10_000) throw new HTTPException(413, { message: "Files can be up to 50 MB." });
  const file = (await c.req.formData()).get("file");
  if (!(file instanceof File) || file.size === 0) throw new HTTPException(400, { message: "No file received." });
  if (!UPLOAD_TYPES.includes(file.type)) throw new HTTPException(415, { message: "Use a PNG, JPG, WebP, GIF, MP4, MOV or WebM file." });
  if (file.size > MAX_UPLOAD) throw new HTTPException(413, { message: "Files can be up to 50 MB." });
  const url = await fal(c.env).storage.upload(file);
  const { data } = await adminDb(c.env).from("assets")
    .insert({ user_id: c.var.userId, kind: "upload", url, mime: file.type }).select("id").single();
  return c.json({ assetId: data!.id, url, mime: file.type }, 201);
});

// Short-lived links for the user's own files (our private bucket; uploads stay on fal).
app.post("/media/sign", async (c) => {
  const { ids } = z.object({ ids: z.array(z.uuid()).max(200) }).parse(await c.req.json());
  const db = adminDb(c.env);
  const { data: assets } = await db.from("assets").select("id, url, storage_path").in("id", ids).eq("user_id", c.var.userId);
  const paths = (assets ?? []).flatMap((a) => (a.storage_path ? [a.storage_path] : []));
  const { data: signed } = paths.length ? await db.storage.from("media").createSignedUrls(paths, 3600) : { data: [] };
  const byPath = new Map((signed ?? []).map((s) => [s.path, s.signedUrl]));
  return c.json(Object.fromEntries((assets ?? []).map((a) => [a.id, byPath.get(a.storage_path) ?? a.url])));
});

app.post("/billing/checkout", async (c) => {
  const { pack } = z.object({ pack: z.enum(Object.keys(PACKS) as [Pack, ...Pack[]]) }).parse(await c.req.json());
  return c.json({ url: await createCheckout(c.env.STRIPE_SECRET_KEY, c.var.userId, pack, new URL(c.req.url).origin) });
});

// Saved recipes. The browser reads its own list straight from Supabase (RLS); writes come here.
const RecipeBody = z.object({ name: z.string().trim().min(1).max(40), text: z.string().trim().min(1).max(2000) });
app.post("/recipes", async (c) => {
  const body = RecipeBody.parse(await c.req.json());
  const db = adminDb(c.env);
  const { count } = await db.from("recipes").select("id", { count: "exact", head: true }).eq("user_id", c.var.userId);
  if ((count ?? 0) >= 20) throw new HTTPException(409, { message: "You can save up to 20 recipes. Delete one first." });
  const { data } = await db.from("recipes").insert({ user_id: c.var.userId, ...body }).select("id, name, text").single();
  return c.json(data, 201);
});
app.delete("/recipes/:id", async (c) => {
  const recipe = await owned(c, "recipes", c.req.param("id"));
  await adminDb(c.env).from("recipes").delete().eq("id", recipe.id);
  return c.json({ ok: true });
});

app.patch("/conversations/:id", async (c) => {
  const convo = await owned(c, "conversations", c.req.param("id"));
  const { title } = z.object({ title: z.string().trim().min(1).max(120) }).parse(await c.req.json());
  await adminDb(c.env).from("conversations").update({ title }).eq("id", convo.id);
  return c.json({ ok: true });
});

// Delete a chat with its files. Not before its cost is settled: otherwise "generate, then delete
// right away" would be a way to get free generations.
app.delete("/conversations/:id", async (c) => {
  const convo = await owned(c, "conversations", c.req.param("id"));
  const db = adminDb(c.env);
  const { data: open } = await db.from("turns").select("*").eq("conversation_id", convo.id).in("status", ["running", "waiting"]);
  for (const t of open ?? []) await abandonTurn(c.env, t);
  await settleConversation(c.env, convo.id);
  const { count } = await db.from("turns").select("id", { count: "exact", head: true }).eq("conversation_id", convo.id).is("cost", null);
  if (count) throw new HTTPException(409, { message: "This chat is still being billed. Try again in a minute." });

  const { data: files } = await db.from("assets").select("storage_path").eq("conversation_id", convo.id).not("storage_path", "is", null);
  if (files?.length) await db.storage.from("media").remove(files.map((f) => f.storage_path));
  if (convo.fal_conversation_id) await falAgent(c.env).conversations.delete(convo.fal_conversation_id).catch(() => {});
  await db.from("conversations").delete().eq("id", convo.id);
  return c.json({ ok: true });
});

// Users see a short message. Details go to the logs with an id they can quote.
app.onError((e, c) => {
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
  if (e instanceof z.ZodError || e instanceof SyntaxError) return c.json({ error: "Invalid request" }, 400);
  const id = crypto.randomUUID();
  console.error(JSON.stringify({ id, path: c.req.path, error: String(e) }));
  return c.json({ error: "Something went wrong. Please try again.", id }, 500);
});

export default {
  fetch: app.fetch,
  // Every minute: close turns nobody is watching, then settle credits for finished turns.
  async scheduled(_event: unknown, env: Env) {
    const db = adminDb(env);
    const log = (at: string, id: string, e: unknown) => console.error(JSON.stringify({ at, id, error: String(e) }));
    // Finish runs nobody was watching (browser closed), and give up on ones stuck for an hour.
    const { data: stale } = await db.from("turns").select("*").in("status", ["running", "waiting"])
      .lt("created_at", new Date(Date.now() - 2 * 60_000).toISOString()).limit(25);
    for (const t of stale ?? []) {
      try {
        const r = t.fal_response_id && (await falAgent(env).responses.retrieve(t.fal_response_id));
        if (r && isAgentTerminal(r)) await finishTurn(env, t, r);
        else if (!r || Date.parse(t.created_at) < Date.now() - 60 * 60_000) await abandonTurn(env, t);
      } catch (e) { log("cron-close", t.id, e); }
    }
    const { data: unsettled } = await db.from("turns").select("conversation_id").is("cost", null)
      .in("status", ["done", "failed", "cancelled"]).limit(200);
    for (const id of new Set((unsettled ?? []).map((t) => t.conversation_id))) {
      await settleConversation(env, id).catch((e) => log("cron-settle", id, e));
    }
  },
};
