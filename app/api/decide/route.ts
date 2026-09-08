import { NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";

export const runtime = "nodejs";

/* ---------------------------------------------------------------------------
 * Model + config constants (these move fast — keep them in one place)
 * ------------------------------------------------------------------------- */
// gemini-2.5-flash has a much larger free-tier daily allowance than
// gemini-3.5-flash (which caps at 20 req/day and 429s constantly on free tier).
// Same config surface (JSON schema + thinkingBudget), so nothing else changes.
const TEXT_MODEL = "gemini-2.5-flash";
const IMAGE_MODEL = "gemini-3.1-flash-image"; // Nano Banana 2
const IMAGE_MODALITIES = ["Image"];
const TEXT_TEMPERATURE = 0.9;

// OpenAI-compatible text providers, auto-selected when their key is present
// (priority: Groq, then OpenRouter, then Gemini). Generous free tiers, no
// Gemini daily-quota wall. Model is overridable per provider via env var.
const TEXT_PROVIDERS = {
  groq: {
    url: "https://api.groq.com/openai/v1/chat/completions",
    // Groq retires models fast — llama-3.3-70b-versatile was decommissioned
    // (404 model_not_found). gpt-oss-120b is a current, capable, JSON-clean
    // model. Override per deploy with GROQ_MODEL if this one is retired too.
    defaultModel: "openai/gpt-oss-120b",
    envKey: "GROQ_API_KEY",
    envModel: "GROQ_MODEL",
  },
  openrouter: {
    url: "https://openrouter.ai/api/v1/chat/completions",
    defaultModel: "meta-llama/llama-3.3-70b-instruct",
    envKey: "OPENROUTER_API_KEY",
    envModel: "OPENROUTER_MODEL",
  },
} as const;

type TextProvider =
  | { name: "gemini" }
  | { name: "groq" | "openrouter"; url: string; key: string; model: string };

function resolveTextProvider(): TextProvider | null {
  for (const name of ["groq", "openrouter"] as const) {
    const p = TEXT_PROVIDERS[name];
    const key = process.env[p.envKey];
    if (key) {
      return { name, url: p.url, key, model: process.env[p.envModel] || p.defaultModel };
    }
  }
  if (process.env.GEMINI_API_KEY) return { name: "gemini" };
  return null;
}

// Enforce the exact JSON shape so the (thinking-capable) text model can't
// truncate or drift. Paired with thinkingBudget: 0 below — this is structured
// extraction, not a task that benefits from reasoning tokens.
const RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    dish: { type: Type.STRING },
    why: { type: Type.STRING },
    servings: { type: Type.NUMBER },
    ingredients: { type: Type.ARRAY, items: { type: Type.STRING } },
    recipe: { type: Type.ARRAY, items: { type: Type.STRING } },
    macros: {
      type: Type.OBJECT,
      properties: {
        kcal: { type: Type.NUMBER },
        protein: { type: Type.NUMBER },
        carbs: { type: Type.NUMBER },
        fat: { type: Type.NUMBER },
      },
      required: ["kcal", "protein", "carbs", "fat"],
    },
    imagePrompt: { type: Type.STRING },
  },
  required: ["dish", "why", "servings", "ingredients", "recipe", "macros", "imagePrompt"],
};

const MEALDB_SEARCH =
  "https://www.themealdb.com/api/json/v1/1/search.php?s=";

// generic words in a dish name that won't match a meal or ingredient
const STOPWORDS = new Set([
  "and", "with", "the", "a", "an", "of", "in", "on", "for", "your", "my",
  "simple", "quick", "easy", "homemade", "classic", "fresh", "warm", "light",
  "healthy", "creamy", "spicy", "style", "bowl", "plate", "dish",
]);

type ImageSource = "generated" | "photo" | "none";

type DecideBody = {
  mood?: string;
  hunger?: string;
  time?: string;
  diet?: string;
  cuisine?: string;
  servings?: number;
  kitchen?: string;
  exclude?: string[];
};

type Meal = {
  dish: string;
  why: string;
  servings: number;
  ingredients: string[];
  recipe: string[];
  macros: { kcal: number; protein: number; carbs: number; fat: number };
  imagePrompt: string;
};

let _ai: GoogleGenAI | null = null;
function getAi(): GoogleGenAI {
  if (!_ai) {
    _ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  }
  return _ai;
}

/* ---------------------------------------------------------------------------
 * POST /api/decide
 * ------------------------------------------------------------------------- */
export async function POST(req: Request) {
  if (!resolveTextProvider()) {
    return NextResponse.json(
      {
        error:
          "No LLM key set. Set GROQ_API_KEY, OPENROUTER_API_KEY, or GEMINI_API_KEY on the server.",
      },
      { status: 500 }
    );
  }

  let body: DecideBody;
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const inputs = {
    mood: body.mood?.trim() || "Normal",
    hunger: body.hunger?.trim() || "Normal",
    time: body.time?.trim() || "20 min",
    diet: body.diet?.trim() || "Anything",
    cuisine: body.cuisine?.trim() || "Any",
    servings: Math.min(8, Math.max(1, Math.round(Number(body.servings) || 1))),
    kitchen: body.kitchen?.trim() || "",
    // dishes already shown this session — "Try another" sends these so the
    // model picks something genuinely different (last 8 keep the prompt small)
    exclude: Array.isArray(body.exclude)
      ? body.exclude.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(-8)
      : [],
  };

  /* ---- 1. text / reasoning (grounded only in the inputs) ---- */
  let meal: Meal;
  try {
    meal = await pickMeal(inputs);
  } catch (e) {
    console.error("text generation failed:", e);
    return NextResponse.json(
      { error: "could not pick a meal, try again" },
      { status: 502 }
    );
  }

  /* ---- 2. hero image with graceful fallback chain ----
   * Only Gemini can generate images (Nano Banana 2); Groq/OpenRouter can't.
   * So: try AI generation if a Gemini key exists, then a matching real photo,
   * then the placeholder. An image never blocks the result. */
  let image: string | null = null;
  let imageSource: ImageSource = "none";

  if (process.env.GEMINI_API_KEY) {
    try {
      image = await generateImage(meal.imagePrompt || meal.dish);
      imageSource = "generated";
    } catch (genErr) {
      console.warn("image generation failed, falling back to photo:", genErr);
    }
  }
  if (!image) {
    try {
      image = await fetchMealDbPhoto(meal.dish);
      if (image) imageSource = "photo";
    } catch (photoErr) {
      console.warn("photo fallback failed:", photoErr);
    }
  }

  return NextResponse.json({
    dish: meal.dish,
    why: meal.why,
    servings: inputs.servings, // reflect what the user asked for
    ingredients: meal.ingredients,
    recipe: meal.recipe,
    macros: meal.macros,
    image,
    imageSource,
  });
}

/* ---------------------------------------------------------------------------
 * Step 1 — pick exactly one meal, grounded ONLY in the given inputs
 * ------------------------------------------------------------------------- */
async function pickMeal(inputs: {
  mood: string;
  hunger: string;
  time: string;
  diet: string;
  cuisine: string;
  servings: number;
  kitchen: string;
  exclude: string[];
}): Promise<Meal> {
  const prompt = buildPrompt(inputs);
  const raw = await generateMealJson(prompt);
  return normalizeMeal(safeParse(raw));
}

// Generate the meal JSON from whichever provider is configured.
async function generateMealJson(prompt: string): Promise<string> {
  const provider = resolveTextProvider();
  if (!provider) throw new Error("no text provider configured");

  if (provider.name === "gemini") {
    const res = await getAi().models.generateContent({
      model: TEXT_MODEL,
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA,
        temperature: TEXT_TEMPERATURE,
        // no reasoning tokens for a structured pick — avoids thought-token
        // truncation that produced intermittent invalid JSON (502s)
        thinkingConfig: { thinkingBudget: 0 },
      },
    });
    return res.text ?? "";
  }

  // Groq / OpenRouter — OpenAI-compatible chat completions in JSON mode
  const res = await fetch(provider.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${provider.key}`,
    },
    body: JSON.stringify({
      model: provider.model,
      temperature: TEXT_TEMPERATURE,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are a decisive, grounded meal picker. Reply with a single JSON object only, no prose or markdown.",
        },
        { role: "user", content: prompt },
      ],
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`${provider.name} ${res.status}: ${detail.slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return data.choices?.[0]?.message?.content ?? "";
}

function buildPrompt(inputs: {
  mood: string;
  hunger: string;
  time: string;
  diet: string;
  cuisine: string;
  servings: number;
  kitchen: string;
  exclude: string[];
}): string {
  const kitchenLine = inputs.kitchen
    ? `- In my kitchen right now: ${inputs.kitchen}`
    : `- In my kitchen right now: (not specified — do NOT assume any ingredients)`;

  const excludeLine =
    inputs.exclude.length > 0
      ? `\n- Already suggested (you MUST pick a genuinely DIFFERENT dish — not any of these and not a trivial rename): ${inputs.exclude.join("; ")}`
      : "";

  return `You are a decisive, grounded meal picker. Based ONLY on the inputs below, choose EXACTLY ONE meal for the person to eat right now.

Hard rules:
- Stay grounded ONLY in the given inputs. Never invent constraints, allergies, goals, or preferences the user did not state.
- Respect the time-to-cook budget strictly. The recipe must be realistically doable in that time.
- Respect the diet strictly (Veg = vegetarian, High-protein = protein-forward, Light = lower calorie, Anything = no restriction).
- If a cuisine other than "Any" is given, the dish MUST be in that cuisine's style (its typical techniques and flavours), while still using the listed kitchen ingredients. If "Any", choose whatever fits best.
- If ingredients are listed under "In my kitchen", the dish MUST use them. If none are listed, pick something sensible without pretending they have specific items.
- Beyond the listed kitchen items, only assume basic staples (salt, pepper, cooking oil or butter, water). Do NOT introduce other specific ingredients the user did not mention.
- Match the mood and hunger level (e.g. Lazy + 5 min = minimal effort; Starving = larger/filling).
- If an "Already suggested" list is given, you MUST choose a genuinely different dish — a different preparation or format (for example soup vs stir-fry vs baked vs omelette vs porridge vs sandwich), NOT the same dish reworded and NOT the same ingredients merely rearranged into another "rice bowl".
- The "why" is one warm, human sentence (max 30 words) that references the actual inputs (their mood, time, diet, or ingredients). No clichés, no invented facts.
- Make the recipe for exactly ${inputs.servings} serving(s): scale every ingredient quantity to feed ${inputs.servings}, and set "servings" to ${inputs.servings}.
- Macros are a realistic estimate for ONE serving (not the whole batch).

Inputs:
- Mood: ${inputs.mood}
- How hungry: ${inputs.hunger}
- Time to cook: ${inputs.time}
- Diet: ${inputs.diet}
- Cuisine: ${inputs.cuisine}
- Servings needed: ${inputs.servings}
${kitchenLine}${excludeLine}

Return EXACTLY this JSON object and nothing else (no markdown fences, no commentary):
{"dish":"","why":"","servings":1,"ingredients":["",""],"recipe":["","",""],"macros":{"kcal":0,"protein":0,"carbs":0,"fat":0},"imagePrompt":""}

Notes on fields:
- "servings": set this to ${inputs.servings} (the number requested). Macros stay per single serving.
- "ingredients": a real ingredient list WITH QUANTITIES scaled for ${inputs.servings} serving(s), one item per entry (e.g. "2 large eggs", "1 cup cooked rice", "1 handful baby spinach", "1 tbsp butter"). Build it around the listed kitchen items; beyond those, only include basic staples. Do not invent specific ingredients the user did not mention.
- "recipe": 4 to 6 clear, complete method steps in order (no step numbers in the text itself). Each step is one concrete action.
- "imagePrompt": a short, appetizing food-photography description of the finished dish (plating, lighting, close-up), no text/watermarks.`;
}

/* ---------------------------------------------------------------------------
 * Step 2 — generate a hero image (Nano Banana 2), returned as a data URL
 * ------------------------------------------------------------------------- */
async function generateImage(imagePrompt: string): Promise<string> {
  const res = await getAi().models.generateContent({
    model: IMAGE_MODEL,
    contents: `Appetizing, photorealistic food photography. ${imagePrompt}. Natural light, shallow depth of field, no text or watermarks.`,
    config: {
      responseModalities: IMAGE_MODALITIES,
    },
  });

  const parts = res.candidates?.[0]?.content?.parts ?? [];
  for (const part of parts) {
    const inline = part.inlineData;
    if (inline?.data) {
      const mime = inline.mimeType || "image/png";
      return `data:${mime};base64,${inline.data}`;
    }
  }
  throw new Error("no inline image data in response");
}

/* ---------------------------------------------------------------------------
 * Fallback — a real food photo from TheMealDB (no API key required).
 *
 * Honest matching: we search the catalog by the dish name and only accept a
 * photo whose meal NAME genuinely overlaps the dish (>= 2 shared significant
 * words, or the sole word for one-word dishes). A loose keyword hit — e.g. a
 * spinach cannelloni photo for "spinach and egg rice bowl" — is rejected, so
 * the UI shows the placeholder instead of a photo of a different dish. No
 * ingredient filtering: that returned arbitrary meals sharing one ingredient.
 * ------------------------------------------------------------------------- */
async function fetchMealDbPhoto(dish: string): Promise<string | null> {
  const dishWords = new Set(significantWords(dish));
  if (dishWords.size === 0) return null;

  // genuine match = shares this many significant words with the dish name
  const threshold = Math.min(2, dishWords.size);

  // name searches: the whole dish name, then each significant word to widen the net
  const queries = [dish.trim(), ...dishWords];

  let best: string | null = null;
  let bestScore = 0;

  for (const q of queries) {
    const meals = await searchMealDb(q);
    for (const meal of meals) {
      if (!meal.strMealThumb || !meal.strMeal) continue;
      // distinct shared words — dedupe so a name repeating one word
      // ("Turkish rice (vermicelli rice)") can't inflate its own score
      const nameWords = new Set(significantWords(meal.strMeal));
      const overlap = [...nameWords].filter((w) => dishWords.has(w)).length;
      if (overlap > bestScore) {
        bestScore = overlap;
        best = meal.strMealThumb;
      }
    }
    if (bestScore >= dishWords.size) break; // perfect match, stop early
  }

  return bestScore >= threshold ? best : null;
}

async function searchMealDb(
  query: string
): Promise<Array<{ strMeal?: string; strMealThumb?: string }>> {
  const q = query.trim();
  if (!q) return [];
  try {
    const res = await fetch(MEALDB_SEARCH + encodeURIComponent(q), {
      cache: "no-store",
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      meals?: Array<{ strMeal?: string; strMealThumb?: string }> | null;
    };
    return data.meals ?? [];
  } catch {
    return [];
  }
}

function significantWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s,]+/)
    .map((w) => w.replace(/[^a-z]/g, ""))
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

/* ---------------------------------------------------------------------------
 * helpers
 * ------------------------------------------------------------------------- */
function safeParse(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // strip ```json … ``` fences or surrounding prose, then retry
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        /* fall through */
      }
    }
    throw new Error("model did not return valid JSON");
  }
}

function normalizeMeal(input: unknown): Meal {
  const obj = (input ?? {}) as Record<string, unknown>;
  const macros = (obj.macros ?? {}) as Record<string, unknown>;

  const recipe = toStringList(obj.recipe, 8);
  if (recipe.length === 0) {
    recipe.push("Combine your ingredients and cook until done to your liking.");
  }

  return {
    dish: str(obj.dish) || "a simple plate",
    why: str(obj.why),
    servings: Math.max(1, num(obj.servings) || 1),
    ingredients: toStringList(obj.ingredients, 16),
    recipe,
    macros: {
      kcal: num(macros.kcal),
      protein: num(macros.protein),
      carbs: num(macros.carbs),
      fat: num(macros.fat),
    },
    imagePrompt: str(obj.imagePrompt) || str(obj.dish),
  };
}

function toStringList(v: unknown, max: number): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .map((x) => x.trim())
    .slice(0, max);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.round(n) : 0;
}
