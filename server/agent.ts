// Everything that talks to the fal Agent: shrink fal's big response snapshot into the small
// TurnView the browser renders, finish a turn (keep copies of the media), and settle its cost.
import { isAgentTerminal, type AgentArtifact, type AgentGenerationSummary, type AgentResponseView } from "@fal-ai/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminDb, falAgent, type Env } from "./env";

export const SKILLS = ["gostudio-director"]; // ours is forced on; other enabled skills load by topic
// The key GoStudio issued allows only these models (no video). Our skill lists them as a hard rule;
// this sets the default so the agent starts from an allowed model.
export const IMAGE_MODEL = "google/nano-banana-2.1";
export const MIN_CREDITS = 5;
export const MAX_HOLD = 40; // one image costs about 5–15 credits; the unused part is refunded
const NANO_USD_PER_CREDIT = 10_000_000; // 1 credit = 1 US cent...
const PRICE_MULTIPLIER = 1.25; // ...of real fal cost, plus 25% to cover payment fees and margin
const UNPRICED_FALLBACK = 25; // credits per generation fal could not price

export type Question = { id: string; text: string; multiple: boolean; allowText: boolean; options: { id: string; label: string }[] };
export type Media = { artifactId: string; assetId?: string; type: string; url: string; mime: string; prompt?: string };
export type TurnView = {
  status: "running" | "waiting" | "done" | "failed" | "cancelled";
  text: string;
  steps: { id: string; label: string; done: boolean }[];
  ask?: { requestId: string; prompt: string } & ({ kind: "clarification"; questions: Question[] } | { kind: "approval" });
  media: Media[];
  error?: string;
};

const finalStatus = { completed: "done", incomplete: "done", failed: "failed", cancelled: "cancelled" } as const;
const mediaFile = (a: AgentArtifact) =>
  a.kind === "media" ? a.files?.find((f) => /^(image|video|audio)\//.test(f.mime_type)) : undefined;

// Our skill makes the agent state each final prompt on its own "Prompt: ..." line. We lift those
// lines out of the chat text and show them under the result as "Prompt used".
const PROMPT_LINE = /^\s*\**Prompt:?\**:?\s*(.+)$/gim;

export function toView(r: AgentResponseView): TurnView {
  const ask = r.pending_inputs.find((p) => p.status === "pending");
  // Join the agent's separate messages with a blank line (output_text runs them together).
  const raw = r.output.flatMap((o) => (o.type === "message" ? o.content.flatMap((c) => (c.type === "output_text" ? [c.text] : [])) : [])).join("\n\n") || r.output_text;
  const prompts = [...raw.matchAll(PROMPT_LINE)].map((m) => m[1].trim().replace(/^"|"$/g, ""));
  return {
    status: isAgentTerminal(r) ? finalStatus[r.status as keyof typeof finalStatus] : ask ? "waiting" : "running",
    text: raw.replace(PROMPT_LINE, "").replace(/\n{3,}/g, "\n\n").trim(),
    steps: (r.fal.activities ?? []).filter((a) => a.kind === "tool")
      .map((a) => ({ id: a.id, label: a.label, done: a.status === "completed" })),
    ask: ask && {
      requestId: ask.id,
      prompt: ask.prompt,
      ...(ask.kind === "clarification"
        ? {
            kind: "clarification" as const,
            questions: ask.questions.map((q) => ({
              id: q.id, text: q.text, multiple: q.multiple, allowText: q.allow_text,
              options: q.options.map((o) => ({ id: o.id, label: o.label })),
            })),
          }
        : { kind: "approval" as const }),
    },
    media: r.artifacts.flatMap((a) => {
      const f = mediaFile(a);
      return f ? [{ artifactId: a.id, type: a.media_type ?? f.mime_type.split("/")[0], url: f.url, mime: f.mime_type, prompt: prompts.at(-1) }] : [];
    }),
    error: r.error ? `Something failed: ${r.error.message}. You only pay for what was actually generated.` : undefined,
  };
}

type TurnRow = { id: string; user_id: string; conversation_id: string; fal_response_id: string | null };

// The response stopped for good: record the result, keep our own copy of every file, save the
// exact prompt the agent sent. Credits are settled later by settleConversation (fal prices settle late).
export async function finishTurn(env: Env, turn: TurnRow, r: AgentResponseView): Promise<TurnView> {
  const db = adminDb(env);
  const view = toView(r);
  if (view.status === "running" || view.status === "waiting") view.status = "cancelled"; // still "cancelling" on fal

  const artifacts = new Map(r.artifacts.map((a) => [a.id, a]));
  view.media = await Promise.all(view.media.map(async (m) => {
    // Exact prompt from fal's request log when the key may read it; otherwise the agent's "Prompt:" line.
    const prompt = (await promptFor(env, artifacts.get(m.artifactId)!).catch(() => undefined)) ?? m.prompt;
    const { data } = await db.from("assets").upsert({
      user_id: turn.user_id, conversation_id: turn.conversation_id, turn_id: turn.id,
      kind: m.type, url: m.url, mime: m.mime, fal_artifact_id: m.artifactId, prompt_used: prompt,
    }, { onConflict: "fal_artifact_id" }).select("id").single();
    if (data) await keepCopy(db, `${turn.user_id}/${data.id}`, m).catch((e) => console.error(JSON.stringify({ at: "copy", error: String(e) })));
    return { ...m, assetId: data?.id, prompt };
  }));

  await db.from("turns").update({ status: view.status, view }).eq("id", turn.id).in("status", ["running", "waiting"]);
  await db.from("conversations").update({ updated_at: new Date().toISOString() }).eq("id", turn.conversation_id);
  return view;
}

// Ask fal's request log for the exact model input. The agent's tool activity does not include it.
async function promptFor(env: Env, a: AgentArtifact): Promise<string | undefined> {
  const { model, request_id } = a.metadata ?? {};
  if (typeof model !== "string" || typeof request_id !== "string") return;
  const q = new URLSearchParams({ endpoint_id: model, request_id, expand: "payloads" });
  const res = await fetch(`https://api.fal.ai/v1/models/requests/by-endpoint?${q}`, { headers: { Authorization: `Key ${env.FAL_KEY}` } });
  const prompt = res.ok ? (await res.json()).items?.[0]?.json_input?.prompt : undefined;
  return typeof prompt === "string" ? prompt : undefined;
}

// Copy a generated file into our private bucket. Only fal-hosted URLs are fetched (no SSRF).
async function keepCopy(db: SupabaseClient, key: string, m: Media) {
  if (!/^https:\/\/([a-z0-9-]+\.)*fal\.media\//.test(m.url)) return;
  const res = await fetch(m.url);
  if (!res.ok) throw new Error(`download ${res.status}`);
  const path = `${key}.${m.mime.split("/")[1]?.replace(/[^a-z0-9]/g, "") || "bin"}`;
  const { error } = await db.storage.from("media").upload(path, await res.blob(), { contentType: m.mime, upsert: true });
  if (error) throw error;
  await db.from("assets").update({ storage_path: path }).eq("id", key.split("/")[1]);
}

// Charge the real cost once fal has priced it. fal reports cost per conversation, so:
// due = conversation total − what earlier turns already paid, charged to the unsettled turn(s).
export async function settleConversation(env: Env, conversationId: string) {
  const db = adminDb(env);
  const { data: convo } = await db.from("conversations").select("fal_conversation_id").eq("id", conversationId).single();
  const { data: turns } = await db.from("turns").select("id, status, cost, view").eq("conversation_id", conversationId).order("created_at");
  if (!convo?.fal_conversation_id || !turns || turns.some((t) => t.status === "running" || t.status === "waiting")) return;
  // Charge the turn that produced the result (not, say, an earlier attempt that failed).
  const hasMedia = (t: { view: TurnView | null }) => (t.view?.media.length ?? 0) > 0;
  const unsettled = turns.filter((t) => t.cost === null).sort((a, b) => Number(hasMedia(b)) - Number(hasMedia(a)));
  if (!unsettled.length) return;

  // pricingSettling is sent by the API but missing from the alpha SDK's types.
  const s: AgentGenerationSummary & { pricingSettling?: boolean } =
    await falAgent(env).conversations.generationSummary(convo.fal_conversation_id);
  if (s.pricingSettling) return; // try again on the next cron run
  const total = Math.ceil((s.totalCostNanoUsd / NANO_USD_PER_CREDIT) * PRICE_MULTIPLIER) + s.unpricedRequestCount * UNPRICED_FALLBACK;
  let due = Math.max(0, total - turns.reduce((sum, t) => sum + (t.cost ?? 0), 0));
  for (const t of unsettled) {
    await db.rpc("settle_turn", { p_turn: t.id, p_cost: due });
    due = 0;
  }
}

// Stops a turn that is still open on fal (for example, a question the user never answered).
export async function abandonTurn(env: Env, turn: TurnRow) {
  if (!turn.fal_response_id) {
    await adminDb(env).rpc("settle_turn", { p_turn: turn.id, p_cost: 0, p_status: "failed" });
    return;
  }
  const agent = falAgent(env);
  let r = await agent.responses.retrieve(turn.fal_response_id);
  if (!isAgentTerminal(r)) r = await agent.responses.cancel(turn.fal_response_id);
  await finishTurn(env, turn, r);
}
