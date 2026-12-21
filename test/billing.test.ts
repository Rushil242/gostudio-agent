// The Stripe webhook check: only a correctly signed, recent payload is accepted.
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyStripeSignature } from "../server/billing";

const secret = "whsec_test_secret";
const body = JSON.stringify({ type: "checkout.session.completed", data: { object: { id: "cs_1" } } });
const sign = (payload: string, t: number, key = secret) =>
  `t=${t},v1=${createHmac("sha256", key).update(`${t}.${payload}`).digest("hex")}`;
const now = Date.now();
const t = Math.floor(now / 1000);

describe("verifyStripeSignature", () => {
  it("accepts a valid signature", async () => {
    expect(await verifyStripeSignature(secret, body, sign(body, t), now)).toBe(true);
  });
  it("rejects a forged signature", async () => {
    expect(await verifyStripeSignature(secret, body, sign(body, t, "whsec_attacker"), now)).toBe(false);
  });
  it("rejects a tampered body (e.g. more credits)", async () => {
    expect(await verifyStripeSignature(secret, body.replace("cs_1", "cs_2"), sign(body, t), now)).toBe(false);
  });
  it("rejects a replay older than 5 minutes", async () => {
    expect(await verifyStripeSignature(secret, body, sign(body, t - 600), now)).toBe(false);
  });
  it("rejects a missing header", async () => {
    expect(await verifyStripeSignature(secret, body, "", now)).toBe(false);
  });
});
