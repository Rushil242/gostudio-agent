// One-click recipes: a saved instruction you rerun on any new idea or attached photo.
// A few built-in ones, plus the user's own (read from Supabase with RLS, saved via our API).
import { useEffect, useState } from "react";
import { api, supabase } from "./api";

type Recipe = { id?: string; name: string; text: string };
const BUILT_IN: Recipe[] = [
  { name: "Studio product shot", text: "Turn the attached product into a clean e-commerce photo: pure white background, soft studio lighting, gentle shadow, square format. Keep the product exactly as it is." },
  { name: "Story version (9:16)", text: "Make a 9:16 vertical version of the last result for Instagram stories. Keep the subject, style and colors identical; extend the background to fit." },
  { name: "Warmer and brighter", text: "Make the last result warmer and brighter, like golden-hour light. Change nothing else." },
  { name: "Turn into a poster", text: "Turn the last result into a clean, modern poster with space for a headline at the top. Ask me for the headline text." },
];

export function Recipes({ draft, disabled, onRun }: { draft: string; disabled: boolean; onRun: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState<Recipe[]>([]);
  const [error, setError] = useState<string>();

  const load = async () => setMine((await supabase.from("recipes").select("id, name, text").order("created_at")).data ?? []);
  useEffect(() => { if (open) load(); }, [open]);

  async function save() {
    const name = prompt("Name this recipe (e.g. \"My brand style\")")?.trim();
    if (!name) return;
    try {
      await api("POST", "/recipes", { name: name.slice(0, 40), text: draft });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function remove(r: Recipe) {
    if (!confirm(`Delete the recipe "${r.name}"?`)) return;
    await api("DELETE", `/recipes/${r.id}`).catch((e) => setError(e.message));
    load();
  }

  const run = (r: Recipe) => { setOpen(false); onRun(r.text); };

  return (
    <span className="relative">
      <button type="button" onClick={() => setOpen(!open)} className="chip border-sky-200 bg-sky-50 text-sky-700">★ Recipes</button>
      {open && (
        <div className="card absolute bottom-full right-0 z-20 mb-2 w-80 p-2 text-sm">
          <p className="px-2 pb-1 pt-1 text-xs font-semibold uppercase tracking-wider text-slate-400">Your recipes</p>
          {mine.length === 0 && <p className="px-2 pb-2 text-xs text-slate-400">Type an instruction you reuse, then save it here.</p>}
          {mine.map((r) => (
            <div key={r.id} className="group flex items-center rounded-lg hover:bg-teal-50">
              <button type="button" disabled={disabled} onClick={() => run(r)} className="flex-1 truncate p-2 text-left" title={r.text}>{r.name}</button>
              <button type="button" onClick={() => remove(r)} aria-label={`Delete ${r.name}`} className="px-2 text-slate-300 hover:text-rose-500">✕</button>
            </div>
          ))}
          <button type="button" disabled={!draft.trim()} onClick={save}
            className="mt-1 w-full rounded-lg border border-dashed border-teal-300 p-2 text-left text-teal-700 hover:bg-teal-50 disabled:border-slate-200 disabled:text-slate-400">
            + Save what's in the message box
          </button>
          <p className="px-2 pb-1 pt-3 text-xs font-semibold uppercase tracking-wider text-slate-400">Built-in</p>
          {BUILT_IN.map((r) => (
            <button key={r.name} type="button" disabled={disabled} onClick={() => run(r)} title={r.text}
              className="block w-full truncate rounded-lg p-2 text-left hover:bg-sky-50">{r.name}</button>
          ))}
          {error && <p className="px-2 pt-2 text-xs text-rose-600">{error}</p>}
        </div>
      )}
    </span>
  );
}
