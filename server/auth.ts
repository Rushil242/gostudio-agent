// Verifies the Supabase login token on every /api request. The signature is checked against
// Supabase's public keys (JWKS), so a forged or expired token is rejected. Sets c.var.userId.
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env } from "./env";

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined; // cached per Worker instance

export const requireUser = createMiddleware<{ Bindings: Env; Variables: { userId: string } }>(
  async (c, next) => {
    const token = c.req.header("Authorization")?.match(/^Bearer (.+)$/)?.[1];
    if (!token) throw new HTTPException(401, { message: "Please sign in" });
    jwks ??= createRemoteJWKSet(new URL(`${c.env.SUPABASE_URL}/auth/v1/.well-known/jwks.json`));
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: `${c.env.SUPABASE_URL}/auth/v1`,
        audience: "authenticated",
      });
      if (!payload.sub) throw new Error("no subject");
      c.set("userId", payload.sub);
    } catch {
      throw new HTTPException(401, { message: "Session expired, please sign in again" });
    }
    await next();
  },
);
