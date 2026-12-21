// Buying credits with Stripe Checkout (test mode). The browser can only *start* a checkout.
// Credits are added solely by Stripe's webhook, after we verify its signature.
import { HTTPException } from "hono/http-exception";

export const PACKS = {
  starter: { credits: 500, cents: 500, name: "500 GoStudio credits" },
  pro: { credits: 2200, cents: 2000, name: "2,200 GoStudio credits" },
} as const;
export type Pack = keyof typeof PACKS;

export async function createCheckout(secretKey: string | undefined, userId: string, pack: Pack, origin: string) {
  if (!secretKey) throw new HTTPException(503, { message: "Payments aren't set up yet." });
  const p = PACKS[pack];
  const form = new URLSearchParams({
    mode: "payment",
    success_url: `${origin}/?paid=1`,
    cancel_url: `${origin}/`,
    client_reference_id: userId,
    "metadata[user_id]": userId, // read back in the webhook; set by our server, never by the browser
    "metadata[credits]": String(p.credits),
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(p.cents),
    "line_items[0][price_data][product_data][name]": p.name,
  });
  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${secretKey}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const session = await res.json();
  if (!res.ok) throw new Error(`stripe ${res.status}: ${session.error?.message}`);
  return session.url as string;
}

// Stripe signs "<timestamp>.<raw body>" with HMAC-SHA256 using the webhook secret.
// We recompute it, compare in constant time, and reject anything older than 5 minutes (replays).
export async function verifyStripeSignature(secret: string, payload: string, header: string, now = Date.now()) {
  const parts = header.split(",").map((kv) => kv.split("=") as [string, string]);
  const t = parts.find(([k]) => k === "t")?.[1];
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!t || !signatures.length || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return signatures.some((s) => s.length === expected.length && [...s].reduce((d, ch, i) => d | (ch.charCodeAt(0) ^ expected.charCodeAt(i)), 0) === 0);
}
