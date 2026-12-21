// One conversation: loads its history, sends messages with attachments, follows the live stream
// (reconnecting if it drops), answers questions, and runs the feedback loop ("Edit this").
// The composer adds a format choice (sent to the agent as the aspect ratio) and one-click recipes.
import { useEffect, useRef, useState } from "react";
import { api, signMedia, streamTurn, supabase, upload, type Media, type TurnView } from "./api";
import { TurnCard, type Turn } from "./cards";
import { Recipes } from "./Recipes";

const STARTERS = [
  { icon: "👟", text: "A product photo of a white sneaker on a clean studio background" },
  { icon: "🍳", text: "A YouTube thumbnail for my cooking channel" },
  { icon: "☕", text: "A cozy coffee shop logo, minimal and warm" },
  { icon: "🎷", text: "A poster for a jazz night" },
];
const FORMATS = [
  { label: "Auto" },
  { label: "Square", aspect: "1:1" },
  { label: "Story 9:16", aspect: "9:16" },
  { label: "Wide 16:9", aspect: "16:9" },
  { label: "Classic 4:3", aspect: "4:3" },
] as const;
const running = (): TurnView => ({ status: "running", text: "", steps: [], media: [] });
type Ref = { assetId: string; url: string; type: string };

export function Chat({ initialId, onCreated, onChange }: {
  initialId?: string;
  onCreated: (id: string) => void;
  onChange: () => void; // refresh credits and the sidebar
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [refs, setRefs] = useState<Ref[]>([]);
  const [uploading, setUploading] = useState(false);
  const [aspect, setAspect] = useState<string>(); // undefined = let the agent decide
  const [error, setError] = useState<string>();
  const conversationId = useRef(initialId);
  const stream = useRef<AbortController>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const busy = turns.some((t) => t.view.status === "running");

  const setView = (id: string, view: TurnView) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, view } : t)));

  // Follow a turn live. If the connection drops while it is still running, reconnect (work continues on fal).
  async function follow(turnId: string) {
    stream.current?.abort();
    const ctrl = (stream.current = new AbortController());
    let last: TurnView | undefined;
    for (let attempt = 0; attempt < 6 && !ctrl.signal.aborted; attempt++) {
      try {
        await streamTurn(turnId, (v) => { setView(turnId, (last = v)); attempt = 0; }, ctrl.signal); // progress resets retries
      } catch { /* retry below */ }
      if (ctrl.signal.aborted || (last && last.status !== "running")) break;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    if (!ctrl.signal.aborted && (!last || last.status === "running")) setError("Lost connection to the agent. Reopen this chat to check on it.");
    if (last && last.status !== "running" && last.status !== "waiting") showCost(turnId);
    onChange();
  }

  // fal prices a run about a minute after it ends; check back a few times for the settled cost.
  async function showCost(turnId: string, tries = 4) {
    await new Promise((r) => setTimeout(r, 45_000));
    const { data } = await supabase.from("turns").select("cost").eq("id", turnId).single();
    if (data?.cost != null) setTurns((ts) => ts.map((t) => (t.id === turnId ? { ...t, cost: data.cost } : t)));
    else if (tries > 1) showCost(turnId, tries - 1);
  }

  // Load history once (with fresh links to stored files). If the last turn is still going, reattach.
  useEffect(() => {
    if (!initialId) return;
    (async () => {
      const { data } = await supabase.from("turns").select("id, prompt, status, view, cost").eq("conversation_id", initialId).order("created_at");
      const list: Turn[] = (data ?? []).map((t) => ({ id: t.id, prompt: t.prompt, cost: t.cost, view: t.view ?? { ...running(), status: t.status } }));
      const urls = await signMedia(list.flatMap((t) => t.view.media.flatMap((m) => (m.assetId ? [m.assetId] : [])))).catch(() => ({} as Record<string, string>));
      setTurns(list.map((t) => ({ ...t, view: { ...t.view, media: t.view.media.map((m) => ({ ...m, url: (m.assetId && urls[m.assetId]) || m.url })) } })));
      const last = list.at(-1);
      if (last && ["running", "waiting"].includes(last.view.status)) follow(last.id);
    })();
    return () => stream.current?.abort();
  }, []);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" }); // braces: newer browsers return a Promise here
  }, [turns]);

  async function send(prompt: string) {
    if (!prompt.trim() || busy || uploading) return;
    setError(undefined);
    try {
      const res = await api<{ turnId: string; conversationId: string }>("POST", "/turns", {
        conversationId: conversationId.current, text: prompt, refs: refs.map((r) => r.assetId), aspect,
      });
      setText("");
      setRefs([]);
      // A question left unanswered is closed by the server when you send something new.
      setTurns((ts) => [
        ...ts.map((t) => (t.view.status === "waiting" ? { ...t, view: { ...t.view, status: "cancelled" as const, ask: undefined } } : t)),
        { id: res.turnId, prompt, view: running() },
      ]);
      if (!conversationId.current) onCreated((conversationId.current = res.conversationId));
      follow(res.turnId);
    } catch (e) {
      setText(prompt); // keep what they typed (or the starter they clicked) so retrying is one click
      setError((e as Error).message);
    }
  }

  async function attach(files: FileList | null) {
    if (!files?.length) return;
    setUploading(true);
    setError(undefined);
    try {
      for (const file of [...files].slice(0, 5 - refs.length)) {
        const r = await upload(file);
        setRefs((rs) => [...rs, { assetId: r.assetId, url: URL.createObjectURL(file), type: file.type.split("/")[0] }]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function answer(turn: Turn, body: unknown) {
    try {
      await api("POST", `/turns/${turn.id}/answer`, { requestId: turn.view.ask!.requestId, answer: body });
      setView(turn.id, { ...turn.view, status: "running", ask: undefined });
      follow(turn.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function stop(turn: Turn) {
    stream.current?.abort();
    await api("POST", `/turns/${turn.id}/cancel`).catch((e) => setError(e.message));
    setView(turn.id, { ...turn.view, status: "cancelled" });
    onChange();
  }

  const edit = (m: Media) => m.assetId && setRefs([{ assetId: m.assetId, url: m.url, type: m.type }]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-6">
          {turns.length === 0 && (
            <div className="mt-10 text-center">
              <span className="inline-block rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-medium text-teal-700">AI creative agent</span>
              <h2 className="mt-4 text-3xl font-semibold tracking-tight text-slate-900">
                What do you want to <span className="bg-gradient-to-r from-teal-600 to-sky-500 bg-clip-text text-transparent">make</span>?
              </h2>
              <p className="mx-auto mt-2 max-w-md text-slate-500">Describe it in your own words. I'll ask if I need anything, then write the detailed prompt for you.</p>
              <div className="mt-8 grid gap-3 text-left sm:grid-cols-2">
                {STARTERS.map((s) => (
                  <button key={s.text} onClick={() => send(s.text)} className="card flex items-start gap-3 p-4 text-left text-sm text-slate-700 transition hover:-translate-y-0.5 hover:border-teal-300 hover:shadow-md">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-teal-50 to-sky-100 text-lg">{s.icon}</span>
                    {s.text}
                  </button>
                ))}
              </div>
              <p className="mt-6 text-xs text-slate-400">Tip: attach a photo with 📎 and say what to change, or press "Edit this" on any result.</p>
            </div>
          )}
          {turns.map((t) => (
            <TurnCard key={t.id} turn={t} onAnswer={(a) => answer(t, a)} onEdit={edit} onStop={() => stop(t)} />
          ))}
          <div ref={bottom} />
        </div>
      </div>

      <form onSubmit={(e) => { e.preventDefault(); send(text); }} className="mx-auto w-full max-w-3xl px-4 pb-4">
        {error && <p role="alert" className="mb-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-sm text-rose-800">{error}</p>}
        {(refs.length > 0 || uploading) && (
          <div className="mb-2 flex flex-wrap items-center gap-2 text-sm text-slate-500">
            {refs.map((r) => (
              <span key={r.assetId} className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
                {r.type === "video" ? <video src={r.url} className="h-10 rounded" /> : <img src={r.url} alt="" className="h-10 rounded" />}
                <button type="button" aria-label="Remove attachment" onClick={() => setRefs(refs.filter((x) => x !== r))} className="px-1 text-slate-400 hover:text-rose-500">✕</button>
              </span>
            ))}
            {uploading ? "Uploading…" : "Using this as the reference"}
          </div>
        )}
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-medium text-slate-400">Format</span>
          {FORMATS.map((f) => {
            const value = "aspect" in f ? f.aspect : undefined;
            return (
              <button key={f.label} type="button" onClick={() => setAspect(value)} className={`chip ${aspect === value ? "chip-on" : ""}`}>{f.label}</button>
            );
          })}
          <span className="ml-auto"><Recipes draft={text} disabled={busy || uploading} onRun={send} /></span>
        </div>
        <div className="flex items-end gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm transition focus-within:border-teal-400 focus-within:ring-4 focus-within:ring-teal-100">
          <label className="cursor-pointer rounded-lg px-1.5 py-1.5 text-lg text-slate-400 hover:bg-slate-50 hover:text-teal-600" title="Attach an image (up to 50 MB)">
            📎
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden
              onChange={(e) => { attach(e.target.files); e.target.value = ""; }} />
          </label>
          <textarea
            value={text} onChange={(e) => setText(e.target.value)} rows={1} maxLength={4000}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }}
            placeholder={refs.length ? "Describe the change, e.g. make the sky purple" : "Describe an image…"}
            className="flex-1 resize-none bg-transparent px-1 py-1.5 text-slate-800 outline-none placeholder:text-slate-400"
          />
          <button disabled={busy || uploading || !text.trim()} className="btn-primary">Send ↑</button>
        </div>
      </form>
    </div>
  );
}
