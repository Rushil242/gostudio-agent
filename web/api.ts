// Browser-side helpers: the Supabase client (login + reading own rows, protected by RLS)
// and calls to our /api, each carrying the user's login token.
import { createClient } from "@supabase/supabase-js";
import type { TurnView } from "../server/agent";

export type { Media, Question, TurnView } from "../server/agent";
export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY);

async function token() {
  return `Bearer ${(await supabase.auth.getSession()).data.session?.access_token ?? ""}`;
}

async function send<T>(method: string, path: string, body?: BodyInit, json = true): Promise<T> {
  const headers: Record<string, string> = { Authorization: await token() };
  if (json) headers["Content-Type"] = "application/json";
  const res = await fetch(`/api${path}`, { method, headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

export const api = <T = { ok: true }>(method: string, path: string, body?: unknown) =>
  send<T>(method, path, body === undefined ? undefined : JSON.stringify(body));

export function upload(file: File) {
  const form = new FormData();
  form.append("file", file);
  return send<{ assetId: string; url: string; mime: string }>("POST", "/uploads", form, false);
}

// Fresh short-lived links for the user's own files, keyed by asset id.
export const signMedia = (ids: string[]) =>
  ids.length ? api<Record<string, string>>("POST", "/media/sign", { ids }) : Promise.resolve({} as Record<string, string>);

// Reads the turn's Server-Sent Events. (EventSource can't send an auth header, so we use fetch.)
export async function streamTurn(turnId: string, onView: (v: TurnView) => void, signal?: AbortSignal) {
  const res = await fetch(`/api/turns/${turnId}/stream`, { headers: { Authorization: await token() }, signal });
  if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? "Could not connect");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const type = event.match(/^event: (.*)$/m)?.[1];
      const data = event.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
      if (type === "view") onView(JSON.parse(data));
      if (type === "fail") throw new Error(data);
    }
  }
}
