// Landing + sign-in: email and password. New accounts must click the confirmation link in their
// email before they can sign in (Supabase sends it and verifies it). Passwords are never stored
// by us: Supabase keeps only a hash. Turnstile (Cloudflare's captcha) guards both forms against
// bots farming free credits; Supabase verifies the captcha token server-side.
import { useEffect, useRef, useState } from "react";
import { supabase } from "./api";
import { Logo } from "./Logo";

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;
type Turnstile = { render(el: HTMLElement, o: { sitekey: string; callback(t: string): void }): string; reset(id: string): void };
const turnstile = () => (window as unknown as { turnstile?: Turnstile }).turnstile;

export function Login() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [captcha, setCaptcha] = useState<string>();
  const [message, setMessage] = useState<{ text: string; resend?: boolean }>();
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string>(undefined);

  useEffect(() => {
    if (!SITE_KEY || !box.current) return;
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js";
    s.onload = () => (widget.current = turnstile()?.render(box.current!, { sitekey: SITE_KEY, callback: setCaptcha }));
    document.head.append(s);
    return () => s.remove();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(undefined);
    const options = { captchaToken: captcha };
    const { data, error } = mode === "signup"
      ? await supabase.auth.signUp({ email, password, options: { ...options, emailRedirectTo: location.origin } })
      : await supabase.auth.signInWithPassword({ email, password, options });
    setBusy(false);
    if (widget.current) { turnstile()?.reset(widget.current); setCaptcha(undefined); } // captcha tokens are single-use

    // Supabase answers a sign-up for an existing, confirmed email with a fake success (no identities) and sends no email.
    if (mode === "signup" && !error && data.user?.identities?.length === 0) {
      setMessage({ text: "This email already has an account. Sign in with your password instead." });
      setMode("signin");
    } else if (mode === "signup" && !error) {
      setMessage({ text: `We sent a confirmation link to ${email}. Click it to activate your account, then sign in here.` });
      setMode("signin");
    } else if (error?.code === "email_not_confirmed") {
      setMessage({ text: "Please confirm your email first. Check your inbox (and spam) for the link.", resend: true });
    } else if (error) {
      setMessage({ text: error.code === "invalid_credentials" ? "Wrong email or password." : error.message });
    }
  }

  async function resend() {
    const { error } = await supabase.auth.resend({ type: "signup", email, options: { emailRedirectTo: location.origin } });
    setMessage({ text: error ? error.message : "Sent again. Check your inbox." });
  }

  return (
    <main className="grid min-h-dvh lg:grid-cols-2">
      <section className="hidden flex-col justify-between bg-gradient-to-br from-teal-600 via-teal-500 to-sky-500 p-12 text-white lg:flex">
        <span className="text-lg font-semibold">GoStudio Agent</span>
        <div>
          <h2 className="text-4xl font-semibold leading-tight">Say it in your own words.<br />Get a studio-quality image.</h2>
          <ul className="mt-8 space-y-3 text-teal-50">
            <li>✦ Asks a quick question when your idea is vague</li>
            <li>✦ Writes the detailed prompt for you</li>
            <li>✦ Edit any result in plain words: "make the sky purple"</li>
          </ul>
        </div>
        <p className="text-sm text-teal-100">Built on the fal Agent SDK</p>
      </section>

      <section className="flex flex-col justify-center gap-6 px-6 py-12">
        <div className="mx-auto w-full max-w-sm">
          <Logo size="lg" />
          <h1 className="mt-8 text-2xl font-semibold text-slate-900">{mode === "signup" ? "Create your account" : "Welcome back"}</h1>
          <p className="mt-1 text-slate-500">{mode === "signup" ? "Start with 100 free credits." : "Sign in to continue creating."}</p>
          <form onSubmit={submit} className="mt-6 flex flex-col gap-3">
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com" className="field" />
            <input type="password" required minLength={8} maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              placeholder={mode === "signup" ? "Choose a password (8+ characters)" : "Password"} className="field" />
            <div ref={box} />
            <button disabled={busy || (!!SITE_KEY && !captcha)} className="btn-primary py-3 text-base">
              {busy ? "Please wait…" : mode === "signup" ? "Create account" : "Sign in"}
            </button>
          </form>
          {message && (
            <p role="status" className="mt-4 rounded-xl border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">
              {message.text}{" "}
              {message.resend && <button onClick={resend} className="font-medium underline">Resend link</button>}
            </p>
          )}
          <p className="mt-6 text-sm text-slate-500">
            {mode === "signin" ? "New here? " : "Already have an account? "}
            <button onClick={() => { setMode(mode === "signin" ? "signup" : "signin"); setMessage(undefined); }} className="font-medium text-teal-700 hover:underline">
              {mode === "signin" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </div>
      </section>
    </main>
  );
}
