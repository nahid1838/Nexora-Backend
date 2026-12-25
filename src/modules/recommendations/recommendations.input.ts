import { z } from "zod";
import { ApiError } from "../../shared/errors/ApiError.js";
import { searchWords } from "../products/catalog-filters.js";
import type { CategoryOption } from "./recommendations.catalog.js";

const body = z.strictObject({
  query: z.string().trim().min(2).max(300),
});

export function readQuery(input: unknown) {
  const result = body.safeParse(input);
  if (!result.success) {
    throw new ApiError(422, "INVALID_QUERY", "Describe what you need in 2–300 characters.");
  }
  return result.data.query;
}

const MAX_TAKA = 1_000_000_000;
// One money token: optional currency mark, an amount and an optional trailing currency word.
const CUR = String.raw`(?:৳|tk\.?|bdt|taka)`;
const NUM = String.raw`(\d{1,3}(?:,\d{3})+|\d+(?:\.\d{1,2})?)`;
const MONEY = String.raw`(?:${CUR}\s*)?${NUM}(?:\s*${CUR})?`;

const range = new RegExp(
  String.raw`\b(?:between|from)\s+${MONEY}\s+(?:${CUR}\s*)?(?:and|to|–|-)\s+${MONEY}`, "iu",
);
const atMost = new RegExp(
  String.raw`\b(?:under|below|less\s+than|up\s*to|within|at\s+most|no\s+more\s+than|max(?:imum)?(?:\s+of)?|budget(?:\s+of|\s+is)?)\s*(?:${CUR}\s*)?${NUM}`, "iu",
);
const atLeast = new RegExp(
  String.raw`\b(?:over|above|more\s+than|at\s+least|min(?:imum)?(?:\s+of)?|starting\s+(?:at|from)|from)\s*(?:${CUR}\s*)?${NUM}`, "iu",
);

function taka(raw: string | undefined) {
  if (!raw) return undefined;
  const value = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(value) || value > MAX_TAKA) return undefined;
  return Math.round(value * 100);
}

export type PriceBounds = { minPrice?: number; maxPrice?: number };

// Reads explicit budget words only. Amounts become integer poisha; the tightest bound wins.
export function readPrice(value: string): PriceBounds {
  let minPrice: number | undefined;
  let maxPrice: number | undefined;
  const bounded = range.exec(value);
  if (bounded) {
    minPrice = taka(bounded[1]);
    maxPrice = taka(bounded[2]);
  }
  const capped = atMost.exec(value);
  if (capped) {
    const amount = taka(capped[1]);
    if (amount !== undefined && (maxPrice === undefined || amount < maxPrice)) maxPrice = amount;
  }
  const floored = atLeast.exec(value);
  if (floored) {
    const amount = taka(floored[1]);
    if (amount !== undefined && (minPrice === undefined || amount > minPrice)) minPrice = amount;
  }
  return {
    ...(minPrice !== undefined && { minPrice }),
    ...(maxPrice !== undefined && { maxPrice }),
  };
}

function singular(token: string) {
  return token.length > 3 && token.endsWith("s") && !token.endsWith("ss") ? token.slice(0, -1) : token;
}

// Generic words never identify a category on their own.
const ignored = new Set(["and", "the", "of", "design"]);

// Every word that identifies a category: the name words, the slug words and joined slug
// pairs (e-books -> ebooks -> ebook), singularized so "templates" meets "template".
function categoryWords(category: CategoryOption) {
  const parts = category.slug.split("-").filter(Boolean);
  const joined = parts.slice(1).map((part, index) => parts[index] + part);
  return [...new Set(searchWords([category.name, parts.join(" "), joined.join(" ")].join(" "))
    .map(singular)
    .filter(word => word.length > 1 && !ignored.has(word)))];
}

// The category named by the query, if any: two matching words, or one matching word no
// other active category uses. Ambiguous words such as "templates" or "assets" stay out.
export function readCategory(value: string, categories: CategoryOption[]) {
  const words = new Set(searchWords(value).map(singular));
  if (!words.size || !categories.length) return undefined;
  const lists = categories.map(category => ({ category, words: categoryWords(category) }));
  const frequency = new Map<string, number>();
  for (const list of lists) {
    for (const word of list.words) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  }
  let match: CategoryOption | undefined;
  let best = { hits: 0, length: 0 };
  for (const list of lists) {
    const hits = list.words.filter(word => words.has(word));
    if (!hits.length) continue;
    if (hits.length < 2 && !hits.some(word => frequency.get(word) === 1)) continue;
    if (hits.length > best.hits || (hits.length === best.hits && list.category.name.length > best.length)) {
      match = list.category;
      best = { hits: hits.length, length: list.category.name.length };
    }
  }
  return match;
}

const filler = new Set(`a an the and or but for of to in on at with without by from as is are am be
been being was were has have had do does did i me my mine we our us you your it its this that these
those there here what which who how when where why can could should would will shall may might must
need needs want wants wanted like looking look find search searching show give please help recommend
recommendation recommendations suggest suggestion suggestions ai nexora something anything some any
best good great top under below above over less more than between upto up within most max maximum
min minimum budget price prices cost taka tk bdt poisha cheap affordable low high range around about
near per each new old latest recent simple easy small big large using use used`
  .split(/\s+/));

// Bounded keywords for the catalog match and the model prompt: no filler, no bare numbers.
export function readKeywords(value: string) {
  return searchWords(value)
    .filter(word => word.length > 1 && !/^\d+$/.test(word) && !filler.has(word))
    .slice(0, 12);
}
