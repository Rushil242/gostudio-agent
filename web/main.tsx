// Entry point: shows the login page until Supabase reports a session, then the app.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "./api";
import { App } from "./App";
import { Login } from "./Login";
import "./styles.css";

function Root() {
  const [session, setSession] = useState<Session | null>();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    const timer = setTimeout(() => setSlow(true), 8000); // sign-in service unreachable: say so, not a blank page
    return () => { data.subscription.unsubscribe(); clearTimeout(timer); };
  }, []);
  if (session === undefined)
    return <p className="p-8 text-center text-slate-500">{slow ? "Can't reach the sign-in service. Check your connection, then refresh the page." : "Loading…"}</p>;
  return session ? <App email={session.user.email} /> : <Login />;
}

createRoot(document.getElementById("root")!).render(<StrictMode><Root /></StrictMode>);
