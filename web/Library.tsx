// Everything the user has generated or uploaded, newest first. Click a result to reopen its chat.
import { useEffect, useState } from "react";
import { signMedia, supabase } from "./api";

type Asset = { id: string; kind: string; mime: string | null; prompt_used: string | null; conversation_id: string | null; url: string };

export function Library({ onOpen }: { onOpen: (conversationId: string) => void }) {
  const [assets, setAssets] = useState<Asset[]>();
  useEffect(() => {
    (async () => {
      const { data } = await supabase.from("assets").select("id, kind, mime, prompt_used, conversation_id, url")
        .order("created_at", { ascending: false }).limit(200);
      const urls = await signMedia((data ?? []).map((a) => a.id)).catch(() => ({} as Record<string, string>));
      setAssets((data ?? []).map((a) => ({ ...a, url: urls[a.id] ?? a.url })));
    })();
  }, []);

  if (!assets) return <p className="p-6 text-slate-500">Loading…</p>;
  if (!assets.length) return <p className="p-6 text-slate-500">Nothing here yet. Everything you create or upload will appear here.</p>;
  return (
    <div className="h-full overflow-y-auto">
      <div className="grid grid-cols-2 gap-3 p-4 md:grid-cols-3 lg:grid-cols-4">
        {assets.map((a) => (
          <figure key={a.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm transition hover:shadow-md">
            <button className="block w-full" onClick={() => a.conversation_id && onOpen(a.conversation_id)} disabled={!a.conversation_id}>
              {a.mime?.startsWith("video/") ? <video src={a.url} muted loop playsInline onMouseEnter={(e) => e.currentTarget.play()} className="aspect-square w-full object-cover" />
                : a.mime?.startsWith("audio/") ? <audio src={a.url} controls className="w-full p-2" />
                : <img src={a.url} alt={a.prompt_used ?? "Upload"} loading="lazy" className="aspect-square w-full object-cover" />}
            </button>
            <figcaption className="line-clamp-2 p-2 text-xs text-slate-500" title={a.prompt_used ?? ""}>
              {a.kind === "upload" ? "Your upload" : a.prompt_used ?? "Generated"}
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
