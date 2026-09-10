"use client";

import { useState, useEffect } from "react";

/* ---------- options (match the target design) ---------- */
const MOODS = ["Tired", "Stressed", "Happy", "Lazy", "Adventurous"];
const HUNGER = ["Snack", "Peckish", "Starving"];
const TIMES = ["5 min", "20 min", "45 min+"];
const DIETS = ["Anything", "Veg", "High-protein", "Light"];
const SERVINGS = ["1", "2", "4"];
const CUISINES = ["Any", "Italian", "Mexican", "Indian", "Asian", "Mediterranean"];

const LOAD_LINES = [
  "reading your inputs…",
  "ruling out what won't fit…",
  "plating your pick…",
];

const TAG: Record<Result["imageSource"], string> = {
  generated: "nano banana 2 · ai image",
  photo: "real photo · fallback",
  none: "no image yet",
};

/* ---------- types (real result shape from /api/decide) ---------- */
type Result = {
  dish: string;
  why: string;
  servings: number;
  ingredients: string[];
  recipe: string[];
  macros: { kcal: number; protein: number; carbs: number; fat: number };
  image: string | null;
  imageSource: "generated" | "photo" | "none";
};

type Phase = "ask" | "loading" | "reveal" | "cooking";

export default function Page() {
  const [phase, setPhase] = useState<Phase>("ask");
  const [mood, setMood] = useState("Tired");
  const [hunger, setHunger] = useState("Starving");
  const [time, setTime] = useState("20 min");
  const [diet, setDiet] = useState("Anything");
  const [cuisine, setCuisine] = useState("Any");
  const [servings, setServings] = useState("1");
  const [kitchen, setKitchen] = useState("eggs, spinach, rice");

  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadIdx, setLoadIdx] = useState(0);
  const [seen, setSeen] = useState<string[]>([]); // dishes shown this session

  // cycle the loading lines
  useEffect(() => {
    if (phase !== "loading") return;
    setLoadIdx(0);
    const id = setInterval(() => {
      setLoadIdx((i) => (i + 1) % LOAD_LINES.length);
    }, 700);
    return () => clearInterval(id);
  }, [phase]);

  // fresh = a brand-new decision (clears history); otherwise "try another"
  // excludes everything shown so far so the model picks a different dish
  async function decide(fresh = false) {
    setError(null);
    setPhase("loading");
    const exclude = fresh ? [] : seen;
    const startedAt = Date.now();
    try {
      const res = await fetch("/api/decide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mood, hunger, time, diet, cuisine, servings: Number(servings), kitchen, exclude }),
      });
      if (!res.ok) throw new Error(`request failed (${res.status})`);
      const data: Result = await res.json();
      const elapsed = Date.now() - startedAt;
      if (elapsed < 1400) await sleep(1400 - elapsed);
      setResult(data);
      setSeen(fresh ? [data.dish] : [...exclude, data.dish]);
      setPhase("reveal");
    } catch (e) {
      setError(e instanceof Error ? e.message : "something went wrong, try again");
      setPhase("ask");
    }
  }

  return (
    <div className="app page-in">
      <section className="brand">
        <div className="mark">
          <span className="star">✦</span> what should i eat today?
        </div>
        <div className="brand-mid">
          <h1 className="hero">
            Quit staring
            <br />
            into the <em>fridge.</em>
          </h1>
          <p className="lede">
            Tell it your mood and what&apos;s lying around. It picks one meal and
            tells you exactly why it fits.
          </p>
          <ul className="feats">
            <li>One clear pick</li>
            <li>A real recipe</li>
            <li>Calories &amp; protein</li>
            <li>Why it fits</li>
          </ul>
        </div>
        <div className="ethos">
          <b>Grounded.</b> It only uses what you tell it. No invented
          ingredients, no guessing.
        </div>
      </section>

      <section className="stage">
        <div className="card">
          {phase === "ask" && (
            <AskView
              {...{ mood, setMood, hunger, setHunger, time, setTime, diet, setDiet, cuisine, setCuisine, servings, setServings, kitchen, setKitchen }}
              onDecide={() => decide(true)}
              error={error}
            />
          )}

          {phase === "loading" && (
            <div className="load">
              <div className="spinner" />
              <p>{LOAD_LINES[loadIdx]}</p>
            </div>
          )}

          {phase === "reveal" && result && (
            <ResultView
              result={result}
              onCook={() => setPhase("cooking")}
              onAgain={() => decide(false)}
            />
          )}

          {phase === "cooking" && result && (
            <CookView result={result} onExit={() => setPhase("reveal")} />
          )}
        </div>
      </section>
    </div>
  );
}

/* ================= ask ================= */
function AskView(props: {
  mood: string; setMood: (v: string) => void;
  hunger: string; setHunger: (v: string) => void;
  time: string; setTime: (v: string) => void;
  diet: string; setDiet: (v: string) => void;
  cuisine: string; setCuisine: (v: string) => void;
  servings: string; setServings: (v: string) => void;
  kitchen: string; setKitchen: (v: string) => void;
  onDecide: () => void;
  error: string | null;
}) {
  return (
    <div id="ask">
      <p className="step-label">
        <b>01</b>&nbsp;&nbsp;tell it about you
      </p>

      <ChipGroup label="Mood" options={MOODS} value={props.mood} onChange={props.setMood} />
      <ChipGroup label="How hungry" options={HUNGER} value={props.hunger} onChange={props.setHunger} />
      <ChipGroup label="How long" options={TIMES} value={props.time} onChange={props.setTime} />
      <ChipGroup label="Diet" options={DIETS} value={props.diet} onChange={props.setDiet} />
      <ChipGroup label="Cuisine" options={CUISINES} value={props.cuisine} onChange={props.setCuisine} />
      <ChipGroup label="Servings" options={SERVINGS} value={props.servings} onChange={props.setServings} />

      <div className="group">
        <label className="lab" htmlFor="kitchen">
          What&apos;s in your kitchen <span style={{ color: "var(--muted)" }}>(optional)</span>
        </label>
        <input
          id="kitchen"
          className="field"
          placeholder="eggs, spinach, rice…"
          value={props.kitchen}
          onChange={(e) => props.setKitchen(e.target.value)}
        />
      </div>

      <button className="cta" onClick={props.onDecide}>
        Decide for me <span className="arrow">→</span>
      </button>
      <p className="foot">only uses what you tell it · never invents ingredients</p>

      {props.error && (
        <p className="foot" style={{ color: "var(--accent)" }}>
          {props.error}
        </p>
      )}
    </div>
  );
}

function ChipGroup(props: {
  label: string;
  options: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="group">
      <span className="lab">{props.label}</span>
      <div className="chips">
        {props.options.map((opt) => (
          <button
            key={opt}
            type="button"
            className="chip"
            aria-pressed={props.value === opt}
            onClick={() => props.onChange(opt)}
          >
            {opt}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ================= reveal ================= */
function ResultView(props: {
  result: Result;
  onCook: () => void;
  onAgain: () => void;
}) {
  const { result } = props;
  const KEYS: Array<[string, number]> = [
    ["kcal", result.macros.kcal],
    ["protein", result.macros.protein],
    ["carbs", result.macros.carbs],
    ["fat", result.macros.fat],
  ];

  return (
    <div className="result">
      <div className="reveal">
        <p className="step-label">
          <b>02</b>&nbsp;&nbsp;tonight&apos;s pick
        </p>

        <div className="plate">
          {result.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={result.image} alt={result.dish} />
          ) : (
            <svg
              viewBox="0 0 64 64"
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M8 30h48" />
              <path d="M11 30a21 21 0 0 0 42 0" />
              <path d="M26 14c0 3-3 3-3 6s3 3 3 6" />
              <path d="M35 12c0 3-3 3-3 6s3 3 3 6" />
            </svg>
          )}
          <span className="tag">{TAG[result.imageSource]}</span>
        </div>

        <h2 className="dish">{result.dish}</h2>
        <p className="why">{result.why}</p>

        {result.ingredients.length > 0 && (
          <div className="rsec">
            <div className="rsec-head">
              <span className="rlabel">Ingredients</span>
              <span className="serves">serves {result.servings}</span>
            </div>
            <ul className="ing-list">
              {result.ingredients.map((ing, i) => (
                <li key={i}>{ing}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="rsec">
          <div className="rsec-head">
            <span className="rlabel">Method</span>
          </div>
          <div className="steps">
            {result.recipe.map((s, i) => (
              <div className="s" key={i}>
                <span className="n">{i + 1}</span>
                <span>{s}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="macros">
          {KEYS.map(([k, v], i) => (
            <div className="macro" key={k}>
              <div className="v">{i === 0 ? v : `${v}g`}</div>
              <div className="k">{k}</div>
            </div>
          ))}
        </div>

        <div className="actions">
          <button className="cook" onClick={props.onCook}>
            Start cooking
          </button>
          <button className="again" onClick={props.onAgain}>
            ↻ Try another
          </button>
        </div>
      </div>
    </div>
  );
}

/* ================= cooking ================= */
function CookView({
  result,
  onExit,
}: {
  result: Result;
  onExit: () => void;
}) {
  const steps = result.recipe;
  const n = steps.length;
  const [i, setI] = useState(0);
  const done = i >= n;

  // auto-advance through the method, one step at a time
  useEffect(() => {
    if (done) return;
    const t = setTimeout(() => setI((x) => x + 1), 3800);
    return () => clearTimeout(t);
  }, [i, done]);

  const advance = () => setI((x) => Math.min(x + 1, n));
  const pct = done ? 100 : Math.round(((i + 1) / n) * 100);

  return (
    <div className="cooking">
      <div className="pan-scene" aria-hidden="true">
        <div className="steam">
          <span />
          <span />
          <span />
        </div>
        <div className="sizzle">
          <i />
          <i />
          <i />
        </div>
        <svg className="pan" viewBox="0 0 210 80" fill="none">
          <path
            d="M28 30 Q28 62 92 62 Q156 62 156 30"
            fill="rgba(201,45,99,0.06)"
            stroke="var(--accent)"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <ellipse cx="92" cy="30" rx="64" ry="11" fill="#ffffff" stroke="var(--accent)" strokeWidth="3" />
          <line x1="155" y1="31" x2="203" y2="25" stroke="var(--accent)" strokeWidth="7" strokeLinecap="round" />
        </svg>
      </div>

      <span className="rlabel">now cooking</span>
      <h2 className="cook-title">{done ? "Plated. Enjoy." : "In the kitchen"}</h2>

      <div className="cook-progress">
        <i style={{ width: `${pct}%` }} />
      </div>

      {done ? (
        <div className="cook-body">
          <p className="cook-step">Your {result.dish.toLowerCase()} is ready. Dig in.</p>
        </div>
      ) : (
        <div
          className="cook-body"
          role="button"
          tabIndex={0}
          onClick={advance}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              advance();
            }
          }}
        >
          <p className="cook-step">{steps[Math.min(i, n - 1)]}</p>
          <span className="cook-count">
            step {i + 1} of {n} · tap for next
          </span>
        </div>
      )}

      <div className="actions">
        <button className={done ? "cook" : "again"} onClick={onExit}>
          {done ? "Back to your pick" : "Stop cooking"}
        </button>
      </div>
    </div>
  );
}

/* ---------- util ---------- */
function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
