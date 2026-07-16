# what should i eat today? ✦

A tiny Next.js app: an AI that picks **one** meal and tells you **why** — grounded
entirely in your inputs (mood, hunger, time, diet, and what's in your kitchen).
No endless scrolling, no invented constraints. Built as a single screen that films
well vertically for a reel.

- **ask** — pick chips + optional ingredients, tap _decide for me_
- **loading** — spinner + cycling mono status lines
- **reveal** — a result card that animates in (framer-motion staggered reveal): hero
  image scales in, then the dish name, the italic _why this fits you_ line, the 3-step
  recipe, macros, and the _again / edit_ actions.

## Stack

- Next.js (App Router) + TypeScript
- Tailwind CSS v4 + [shadcn/ui](https://ui.shadcn.com) (Card, Input, ToggleGroup, Button)
- [Magic UI](https://magicui.design) — `BlurFade` for the staggered reveal, `ShimmerButton` for the CTA
- [@google/genai](https://www.npmjs.com/package/@google/genai) SDK (server-side only)
- No database, no auth. One screen.

## How grounding works

`app/api/decide/route.ts` (runtime `nodejs`) does two things, server-side:

1. **Text / reasoning** — `gemini-2.5-flash` with `responseMimeType: "application/json"`
   and `temperature: 0.9`. The prompt forces the model to stay grounded **only** in the
   given inputs, respect the time + diet strictly, use listed ingredients if any, and
   return exactly:

   ```json
   { "dish": "", "why": "", "recipe": ["", "", ""],
     "macros": { "kcal": 0, "protein": 0, "carbs": 0, "fat": 0 }, "imagePrompt": "" }
   ```

   The `why` references the actual inputs in one warm sentence (≤30 words).

2. **Hero image** — `gemini-3.1-flash-image` (Nano Banana 2) with
   `responseModalities: ["Image"]`, returned as a data URL.

### Graceful fallback (the brand story)

Image generation is wrapped in try/catch:

1. **generated** — Nano Banana 2 image (data URL)
2. **photo** — if that fails, a real food photo from
   [TheMealDB](https://www.themealdb.com/) (`search.php?s=<first 2 words of dish>`, no key),
   using `meals[0].strMealThumb`
3. **none** — if that also fails, `image: null` and the UI shows a placeholder

The response includes an `imageSource: "generated" | "photo" | "none"` field, shown as a
small tag on the hero. An image failure never breaks the app.

> Model strings and the image `responseModalities` config move fast, so the model names
> live in constants at the top of `app/api/decide/route.ts` — change them there.

## Run locally

```bash
npm install
```

Create `.env.local` in the project root with a key from
[aistudio.google.com/apikey](https://aistudio.google.com/apikey):

```bash
# .env.local
GEMINI_API_KEY=your_key_here
```

(There's an `.env.local.example` you can copy.)

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Defaults are pre-selected, so it
works immediately on camera.

## Deploy to Vercel

1. Push this repo to GitHub and import it at [vercel.com/new](https://vercel.com/new)
   (framework preset: **Next.js** — auto-detected).
2. Add the environment variable **server-side** so the key never reaches the browser:
   - **Project → Settings → Environment Variables**
   - Name `GEMINI_API_KEY`, value = your key, scope = **Production** (and Preview if you
     want preview deploys to work). Do **not** prefix it with `NEXT_PUBLIC_`.
   - Or via CLI: `vercel env add GEMINI_API_KEY`
3. **Deploy.** The `/api/decide` route runs on the Node.js runtime, so the key stays on
   the server.

## Design

Warm moody-kitchen theme, wired through the shadcn CSS variables in
[`app/globals.css`](app/globals.css). Espresso background `#1f1712`, cards `#2a201a`,
cream text `#f6ede0`, muted `#a8917b`, hairline borders `#3a2c22`. Honey `#eaa54d`
(`--primary`) carries the CTA, selected chips, step numbers, focus rings, and macro
accents; paprika `#d15a34` (`--accent`) is reserved for the _why_ line's left bar only.

Fonts via `next/font/google`: **Fraunces** (`--font-display` — H1, dish name, the italic
_why_ line, step numbers, macro values, button labels) and **DM Sans** (`--font-sans` —
everything else). Small labels are uppercase, tracked, muted. Sentence case for real
content; the whole app is centered in one ~480px card (`min-h-screen` flex) so it fills
the frame on desktop and films well vertically. `prefers-reduced-motion` collapses the
`BlurFade` reveal to an instant render.
