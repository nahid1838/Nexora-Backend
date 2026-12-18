export function readEnv(source: NodeJS.ProcessEnv) {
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

  return { port, siteOrigin };
}

export const env = readEnv(process.env);
