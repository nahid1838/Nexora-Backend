export function readEnv(source: NodeJS.ProcessEnv) {
  const nodeEnv = source.NODE_ENV ?? "development";
  if (!["development", "test", "production"].includes(nodeEnv)) {
    throw new Error("NODE_ENV must be development, test or production.");
  }

  const port = Number(source.PORT ?? 5000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer from 1 to 65535.");
  }

  const siteOrigin = source.SITE_ORIGIN ??
    (source.NODE_ENV === "production" ? undefined : "http://localhost:3000");

  if (!siteOrigin || !URL.canParse(siteOrigin)) {
    throw new Error("SITE_ORIGIN must be a valid website origin.");
  }

  const url = new URL(siteOrigin);
  if (!["http:", "https:"].includes(url.protocol) || url.origin !== siteOrigin) {
    throw new Error("SITE_ORIGIN must contain only the protocol, host and optional port.");
  }

  return { port, siteOrigin, nodeEnv };
}

// Validate lazily so the health check and offline tests work without Atlas.
export function readDatabaseEnv(source: NodeJS.ProcessEnv) {
  const uri = source.MONGODB_URI?.trim();
  const name = source.MONGODB_DB_NAME?.trim();
  if (!name || !/^[a-zA-Z0-9_-]{1,63}$/.test(name) ||
      ["admin", "local", "config"].includes(name.toLowerCase())) {
    throw new Error("Set MONGODB_DB_NAME to a dedicated application database.");
  }
  if (!uri || !/^mongodb(?:\+srv)?:\/\//.test(uri) || /[<>\s]/.test(uri)) {
    throw new Error("Set MONGODB_URI to your MongoDB Drivers connection string.");
  }
  if (uri.startsWith("mongodb+srv://") && !/^mongodb\+srv:\/\/[^:/@?#]+:[^/@?#]+@[^/?#]+/.test(uri)) {
    throw new Error("Atlas requires a database username and encoded password.");
  }
  return { uri, name };
}

export const env = readEnv(process.env);

export function readAuthEnv(source: NodeJS.ProcessEnv) {
  const url = source.BETTER_AUTH_URL;
  const secret = source.BETTER_AUTH_SECRET?.trim();
  const { siteOrigin, nodeEnv } = readEnv(source);
  if (url !== siteOrigin || (nodeEnv === "production" && !url.startsWith("https://"))) {
    throw new Error("BETTER_AUTH_URL must match SITE_ORIGIN and use HTTPS in production.");
  }
  if (!secret || secret.length < 32) throw new Error("A strong BETTER_AUTH_SECRET is required.");
  const clientId = source.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = source.GOOGLE_CLIENT_SECRET?.trim();
  if (Boolean(clientId) !== Boolean(clientSecret)) throw new Error("Set both Google credentials.");
  const google = clientId && clientSecret ? { clientId, clientSecret } : undefined;
  return { url, secret, google };
}
