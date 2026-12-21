// The pieces of one turn in the thread: the user's message, live progress, the agent's reply,
// its questions or cost approval, and the media it made (click to enlarge, Edit this, Download).
import { useState } from "react";
import type { Media, Question, TurnView } from "./api";

export type Turn = { id: string; prompt: string; view: TurnView; cost?: number | null };
type Answer = { question_id: string; selected_option_ids: string[]; text?: string };

export function TurnCard({ turn, onAnswer, onEdit, onStop }: {
  turn: Turn;
  onAnswer: (answer: { kind: "answers"; answers: Answer[] } | { kind: "approval"; decision: "approve" | "reject" }) => void;
  onEdit: (m: Media) => void;
  onStop: () => void;
}) {
  const v = turn.view;
  return (
    <div className="flex flex-col gap-3">
      <p className="max-w-[85%] self-end whitespace-pre-wrap rounded-2xl rounded-br-md bg-teal-600 px-4 py-2.5 text-white shadow-sm">{turn.prompt}</p>
      <div className="flex gap-3">
        <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-teal-500 to-sky-500 text-xs font-bold text-white">G</span>
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {v.status === "running" && <Progress steps={v.steps} onStop={onStop} />}
          {v.text && <p className="whitespace-pre-wrap leading-relaxed text-slate-700">{v.text}</p>}
          {v.ask?.kind === "clarification" && <Questions key={v.ask.requestId} questions={v.ask.questions} onSubmit={(answers) => onAnswer({ kind: "answers", answers })} />}
          {v.ask?.kind === "approval" && (
            <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
              <p className="mb-3 whitespace-pre-wrap text-sm text-amber-900">{v.ask.prompt}</p>
              <div className="flex gap-2">
                <button className="btn-primary" onClick={() => onAnswer({ kind: "approval", decision: "approve" })}>Approve</button>
                <button className="btn" onClick={() => onAnswer({ kind: "approval", decision: "reject" })}>Cancel</button>
              </div>
            </div>
          )}
          {v.media.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">{v.media.map((m) => <MediaCard key={m.artifactId} m={m} onEdit={() => onEdit(m)} />)}</div>
          )}
          {v.error && <p className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{v.error}</p>}
          {v.status === "cancelled" && <p className="text-sm text-slate-400">Stopped.</p>}
          {typeof turn.cost === "number" && <p className="text-xs text-slate-400">{turn.cost} credits used</p>}
        </div>
      </div>
    </div>
  );
}

function Progress({ steps, onStop }: { steps: TurnView["steps"]; onStop: () => void }) {
  return (
    <div className="card overflow-hidden text-sm">
      <div className="h-1 animate-pulse bg-gradient-to-r from-teal-400 via-sky-400 to-teal-400" />
      <div className="p-3">
        <div className="mb-1 flex items-center justify-between">
          <span className="dots font-medium text-slate-700">Working<span>.</span><span>.</span><span>.</span></span>
          <button onClick={onStop} className="text-xs font-medium text-slate-400 hover:text-rose-600">Stop</button>
        </div>
        {steps.length === 0 && <p className="text-slate-400">Reading your request</p>}
        {steps.map((s) => (
          <p key={s.id} className={s.done ? "text-slate-400" : "text-slate-700"}>
            <span className={s.done ? "text-teal-600" : "text-sky-500"}>{s.done ? "✓" : "●"}</span> {s.label}
          </p>
        ))}
      </div>
    </div>
  );
}

function Questions({ questions, onSubmit }: { questions: Question[]; onSubmit: (a: Answer[]) => void }) {
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [text, setText] = useState<Record<string, string>>({});
  const toggle = (q: Question, id: string) => setPicked((p) => {
    const cur = p[q.id] ?? [];
    return { ...p, [q.id]: cur.includes(id) ? cur.filter((x) => x !== id) : q.multiple ? [...cur, id] : [id] };
  });
  // The agent requires every question to have an option or some text.
  const complete = questions.every((q) => picked[q.id]?.length || text[q.id]?.trim());

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-sky-200 bg-sky-50/70 p-4">
      {questions.map((q) => (
        <div key={q.id}>
          <p className="mb-2 font-medium text-slate-800">{q.text}</p>
          <div className="flex flex-wrap gap-2">
            {q.options.map((o) => (
              <button key={o.id} onClick={() => toggle(q, o.id)} className={`chip text-sm ${picked[q.id]?.includes(o.id) ? "chip-on" : ""}`}>
                {o.label}
              </button>
            ))}
          </div>
          {q.allowText && (
            <input value={text[q.id] ?? ""} onChange={(e) => setText({ ...text, [q.id]: e.target.value })} placeholder="Or type your own…"
              maxLength={2000} className="field mt-2 w-full py-2 text-sm" />
          )}
        </div>
      ))}
      <button disabled={!complete} className="btn-primary self-start" onClick={() => onSubmit(questions.map((q) => ({
        question_id: q.id, selected_option_ids: picked[q.id] ?? [], ...(text[q.id]?.trim() ? { text: text[q.id].trim() } : {}),
      })))}>Continue</button>
    </div>
  );
}

function MediaCard({ m, onEdit }: { m: Media; onEdit: () => void }) {
  const [big, setBig] = useState(false);
  return (
    <figure className="card overflow-hidden">
      {m.type === "video" ? <video src={m.url} controls playsInline className="w-full" />
        : m.type === "audio" ? <audio src={m.url} controls className="w-full p-2" />
        : <button onClick={() => setBig(true)} className="block w-full cursor-zoom-in" aria-label="Enlarge image"><img src={m.url} alt={m.prompt ?? "Generated image"} className="w-full" /></button>}
      <figcaption className="flex flex-col gap-2 p-3 text-sm">
        <div className="flex gap-2">
          <button className="btn-primary" onClick={onEdit} disabled={!m.assetId} title={m.assetId ? "Use this as the reference for your next message" : "Available when the task finishes"}>✎ Edit this</button>
          <a className="btn" href={m.url} download target="_blank" rel="noreferrer">↓ Download</a>
        </div>
        {m.prompt && (
          <details className="text-slate-500">
            <summary className="cursor-pointer font-medium">Prompt used</summary>
            <p className="mt-1 whitespace-pre-wrap text-xs">{m.prompt}</p>
          </details>
        )}
      </figcaption>
      {big && (
        <div className="fixed inset-0 z-50 grid cursor-zoom-out place-items-center bg-slate-900/80 p-6 backdrop-blur-sm" onClick={() => setBig(false)}>
          <img src={m.url} alt={m.prompt ?? "Generated image"} className="max-h-[90vh] max-w-[90vw] rounded-xl object-contain shadow-2xl" />
        </div>
      )}
    </figure>
  );
}
