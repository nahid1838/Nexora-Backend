import { z } from "zod";
import { readAiEnv } from "../../config/env.js";

const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/";
const timeoutMs = 12_000;
const maxOutputTokens = 1024;

export type RankPick = { id: string; reason: string };

// Shape and limits of what the provider may return: up to five known-looking catalog IDs
// with one short plain-text reason each. Extra keys or longer text fail validation.
const answer = z.strictObject({
  recommendations: z.array(z.strictObject({
    id: z.string().trim().toLowerCase().regex(/^[0-9a-f]{24}$/),
    reason: z.string().max(240)
      .transform(value => value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim())
      .pipe(z.string().min(1).max(240)),
  })).max(5),
});

// The same contract as a Gemini response schema so free-form JSON stays out of the client.
const responseSchema = {
  type: "OBJECT",
  properties: {
    recommendations: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING", description: "Exact id of a supplied candidate." },
          reason: { type: "STRING", description: "One short evidence-based reason from the candidate's own fields." },
        },
        required: ["id", "reason"],
      },
    },
  },
  required: ["recommendations"],
};

// Only safe classification codes leave this module; provider text can echo request data or keys.
export type GeminiFailure = "not_configured" | "timeout" | "limited" | "provider" | "blocked" | "invalid";

export class GeminiError extends Error {
  constructor(public readonly failure: GeminiFailure) {
    super("Gemini ranking failed: " + failure);
  }
}

function replyText(body: unknown) {
  const payload = body as {
    promptFeedback?: { blockReason?: unknown };
    candidates?: Array<{
      finishReason?: unknown;
      content?: { parts?: Array<{ text?: unknown; thought?: unknown }> };
    }>;
  } | null;
  if (payload?.promptFeedback?.blockReason) throw new GeminiError("blocked");
  const candidate = payload?.candidates?.[0];
  if (!candidate) throw new GeminiError("invalid");
  if (candidate.finishReason !== undefined && candidate.finishReason !== "STOP") {
    throw new GeminiError(candidate.finishReason === "MAX_TOKENS" ? "invalid" : "blocked");
  }
  const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
  const text = parts
    .filter(part => typeof part?.text === "string" && part.thought !== true)
    .map(part => part.text)
    .join("");
  if (!text.trim()) throw new GeminiError("invalid");
  return text;
}

// One bounded, server-only call to Gemini. The key travels in a header, never in the URL or
// response, and every failure becomes a classified GeminiError without provider details.
export async function rankPicks(
  input: { system: string; user: string; send?: typeof fetch },
): Promise<RankPick[]> {
  let config: ReturnType<typeof readAiEnv>;
  try {
    config = readAiEnv(process.env);
  } catch {
    throw new GeminiError("not_configured");
  }
  if (!config) throw new GeminiError("not_configured");

  const send = input.send ?? fetch;
  let response: Response;
  try {
    response = await send(endpoint + encodeURIComponent(config.model) + ":generateContent", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": config.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: input.system }] },
        contents: [{ role: "user", parts: [{ text: input.user }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens,
          responseMimeType: "application/json",
          responseSchema,
        },
      }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new GeminiError((error as { name?: string } | null)?.name === "TimeoutError" ? "timeout" : "provider");
  }

  if (!response.ok) throw new GeminiError(response.status === 429 ? "limited" : "provider");

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new GeminiError((error as { name?: string } | null)?.name === "TimeoutError" ? "timeout" : "invalid");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(replyText(body));
  } catch (error) {
    if (error instanceof GeminiError) throw error;
    throw new GeminiError("invalid");
  }
  const result = answer.safeParse(parsed);
  if (!result.success) throw new GeminiError("invalid");
  return result.data.recommendations;
}
