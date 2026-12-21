// The signed-in shell: chat history on the left (a drawer on phones), credits and "Buy credits"
// in the header, and either a chat or the Library in the middle. History, credits and the Library
// are read straight from Supabase; RLS returns only this user's rows.
import { useEffect, useState } from "react";
import { api, supabase } from "./api";
import { Chat } from "./Chat";
import { Library } from "./Library";
import { Logo } from "./Logo";

type Conversation = { id: string; title: string };

export function App({ email }: { email?: string }) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [credits, setCredits] = useState<number>();
  const [selected, setSelected] = useState<string>();
  const [view, setView] = useState<"chat" | "library">("chat");
  const [chatKey, setChatKey] = useState(0); // changes only when the user switches chats
  const [drawer, setDrawer] = useState(false);
  const [notice, setNotice] = useState<string>();

  async function refresh() {
    const [c, p] = await Promise.all([
      supabase.from("conversations").select("id, title").order("updated_at", { ascending: false }).limit(100),
      supabase.from("profiles").select("credits").single(),
    ]);
    setConversations(c.data ?? []);
    setCredits(p.data?.credits);
  }

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 20_000); // credits settle about a minute after each task
    if (new URLSearchParams(location.search).has("paid")) {
      setNotice("Payment received. Your credits will appear in a few seconds.");
      history.replaceState(null, "", "/");
    }
    return () => clearInterval(timer);
  }, []);

  const open = (id?: string) => { setSelected(id); setView("chat"); setChatKey((k) => k + 1); setDrawer(false); };

  async function remove(id: string) {
    if (!confirm("Delete this chat and its results?")) return;
    try {
      await api("DELETE", `/conversations/${id}`);
      if (id === selected) open(undefined);
      refresh();
    } catch (e) {
      setNotice((e as Error).message);
    }
  }

  async function buy(pack: "starter" | "pro") {
    document.querySelector("details[open]")?.removeAttribute("open");
    try {
      location.href = (await api<{ url: string }>("POST", "/billing/checkout", { pack })).url;
    } catch (e) {
      setNotice((e as Error).message);
    }
  }

  return (
    <div className="flex h-dvh">
      {drawer && <div className="fixed inset-0 z-10 bg-slate-900/30 md:hidden" onClick={() => setDrawer(false)} />}
      <aside className={`${drawer ? "fixed inset-y-0 left-0 z-20 flex" : "hidden"} w-64 shrink-0 flex-col border-r border-slate-200 bg-white md:static md:flex`}>
        <div className="px-4 pb-2 pt-4"><Logo /></div>
        <button onClick={() => open(undefined)} className="btn-primary mx-3 mt-3 py-2">+ New chat</button>
        <button onClick={() => { setView("library"); setDrawer(false); }}
          className={`mx-2 mt-3 rounded-lg px-3 py-2 text-left text-sm font-medium ${view === "library" ? "bg-teal-50 text-teal-800" : "text-slate-600 hover:bg-slate-50"}`}>
          🖼 Library
        </button>
        <p className="mt-4 px-5 pb-1 text-xs font-semibold uppercase tracking-wider text-slate-400">Chats</p>
        <nav className="flex-1 overflow-y-auto px-2">
          {conversations.length === 0 && <p className="px-3 py-2 text-sm text-slate-400">Your chats will appear here.</p>}
          {conversations.map((c) => (
            <div key={c.id} className={`group flex items-center rounded-lg ${view === "chat" && c.id === selected ? "bg-teal-50 text-teal-900" : "text-slate-700 hover:bg-slate-50"}`}>
              <button onClick={() => open(c.id)} className="flex-1 truncate px-3 py-2 text-left text-sm">{c.title}</button>
              <button onClick={() => remove(c.id)} aria-label="Delete chat" className="px-2 text-slate-300 hover:text-rose-500 md:opacity-0 md:group-hover:opacity-100">✕</button>
            </div>
          ))}
        </nav>
        <div className="border-t border-slate-200 p-4 text-xs text-slate-500">
          <p className="truncate">{email}</p>
          <button onClick={() => supabase.auth.signOut()} className="mt-1 font-medium hover:text-teal-700">Sign out</button>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-slate-200 bg-white/80 px-4 py-2.5 backdrop-blur">
          <button onClick={() => setDrawer(true)} aria-label="Open chats" className="text-xl text-slate-600 md:hidden">☰</button>
          <span className="text-sm font-medium text-slate-500">{view === "library" ? "Library" : "Create"}</span>
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-sm font-medium text-teal-800"
            title="1 credit = 1 US cent of generation cost. Credits for a running task are held, then the unused part comes back.">
            ● {credits ?? "…"} credits
          </span>
          <details className="relative">
            <summary className="btn cursor-pointer list-none">Buy</summary>
            <div className="card absolute right-0 z-10 mt-2 flex w-56 flex-col gap-1 p-2 text-sm">
              <button onClick={() => buy("starter")} className="rounded-lg p-2 text-left hover:bg-teal-50">500 credits · $5</button>
              <button onClick={() => buy("pro")} className="rounded-lg p-2 text-left hover:bg-teal-50">2,200 credits · $20</button>
              <p className="px-2 pt-1 text-xs text-slate-400">Test mode: use card 4242 4242 4242 4242</p>
            </div>
          </details>
        </header>
        {notice && (
          <p className="flex justify-between border-b border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900">
            {notice}<button onClick={() => setNotice(undefined)} aria-label="Dismiss">✕</button>
          </p>
        )}
        <div className="min-h-0 flex-1">
          {view === "library" ? <Library onOpen={open} />
            : <Chat key={chatKey} initialId={selected} onCreated={(id) => { setSelected(id); refresh(); }} onChange={refresh} />}
        </div>
      </main>
    </div>
  );
}
