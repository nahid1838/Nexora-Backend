import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { getDatabase } from "../database/client.js";
import { env, readAuthEnv } from "./env.js";

export const audience = "nexora-api";

async function createAuth() {
  const { url, secret, google } = readAuthEnv(process.env);
  const { db, client } = await getDatabase();
  const auth = betterAuth({
    appName: "Nexora",
    baseURL: url,
    basePath: "/api/auth",
    secret,
    trustedOrigins: [url],
    logger: { disabled: true },
    database: mongodbAdapter(db, { client, usePlural: false }),
    user: {
      modelName: "users",
      additionalFields: {
        role: { type: "string", required: true, defaultValue: "Buyer", input: false },
        status: { type: "string", required: true, defaultValue: "Active", input: false },
      },
    },
    account: { accountLinking: { enabled: false } },
    emailAndPassword: { enabled: true, minPasswordLength: 6, maxPasswordLength: 128 },
    socialProviders: google ? { google } : {},
    session: { expiresIn: 7 * 86400, updateAge: 86400, cookieCache: { enabled: false } },
    advanced: {
      useSecureCookies: env.nodeEnv === "production" || url.startsWith("https:"),
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", path: "/" },
    },
    databaseHooks: {
      user: { create: { before: async user => ({
        data: { ...user, email: user.email.trim().toLowerCase(), role: "Buyer", status: "Active" },
      }) } },
      session: { create: { before: async (session, ctx) => {
        // Use the adapter so a just-created user is visible inside the signup transaction.
        const user = await ctx?.context.internalAdapter.findUserById(session.userId);
        if (!user || !("status" in user) || user.status !== "Active") return false;
      } } },
    },
    plugins: [jwt({
      disableSettingJwtHeader: true,
      jwks: { keyPairConfig: { alg: "EdDSA", crv: "Ed25519" } },
      jwt: { issuer: url, audience, expirationTime: "5m", definePayload: ({ session }) => ({ sid: session.id }) },
    })],
  });
  await auth.$context;
  return auth;
}

// Keep auth lazy so health checks and offline tests need no credentials.
let pending: ReturnType<typeof createAuth> | undefined;
export function getAuth() {
  pending ??= createAuth().catch(error => {
    pending = undefined;
    throw error;
  });
  return pending;
}
