import { Router } from "express";
import { GeminiError } from "../../integrations/gemini/rank.js";
import { activeCategories, findCandidates, toCard } from "./recommendations.catalog.js";
import { readCategory, readKeywords, readPrice, readQuery } from "./recommendations.input.js";
import { rankCandidates } from "./recommendations.rank.js";
import { choosePicks, currentCards } from "./recommendations.verify.js";

export const recommendationRoutes = Router();

const emptyNotice = "Nothing matched your request. Try a different budget or describe what you need another way.";
const fallbackNotice = "The AI service did not respond, so these are ordinary catalog matches for your request. You can retry.";

// Mounted at /api/recommendations with a per-caller cost limit. Visitors may call it
// without an account; the query text is validated and bounded before any database read.
recommendationRoutes.post("/", async (request, response) => {
  response.set("Cache-Control", "private, no-store");
  const query = readQuery(request.body);
  const category = readCategory(query, await activeCategories());
  const prices = readPrice(query);
  const limits = { ...prices, ...(category && { categoryId: category.id }) };
  const candidates = await findCandidates({ keywords: readKeywords(query), ...limits });
  const constraints = {
    minPrice: prices.minPrice ?? null,
    maxPrice: prices.maxPrice ?? null,
    category: category?.name ?? null,
  };

  // No candidate means no model call, no cost and no guess.
  if (!candidates.length) {
    response.json({ data: { query, constraints, mode: "ai", notice: emptyNotice, results: [] } });
    return;
  }

  const started = Date.now();
  const requestId = response.getHeader("X-Request-Id");
  try {
    const picks = choosePicks(await rankCandidates(query, candidates), candidates);
    const results = await currentCards(picks, limits);
    // Measure latency and outcomes only; the shopper's text is never logged or stored.
    console.info({ requestId, event: "recommendations_ranked", results: results.length, ms: Date.now() - started });
    response.json({
      data: {
        query, constraints, mode: "ai",
        notice: results.length ? null : emptyNotice,
        results,
      },
    });
  } catch (error) {
    console.warn({
      requestId, event: "recommendations_fallback",
      failure: error instanceof GeminiError ? error.failure : "internal",
      ms: Date.now() - started,
    });
    response.json({
      data: {
        query, constraints, mode: "fallback", notice: fallbackNotice,
        results: candidates.map(candidate => toCard(candidate, null)),
      },
    });
  }
});
