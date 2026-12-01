# Model Test Results — LatihSNBT SLAY Fork

**Date:** 1 Dec 2026, 18:35–18:37 WIB
**Fork:** https://github.com/zukinex/latihsnbt-slay (commit `9be9feb9`, copy of
`zukinex/latihsnbt` at `cb8a6670` — the #BuildHybridAI 2026 submission)
**Goal:** find which free AI model generates SNBT questions best, for the
SLAY HACKS 2026 fork. SLAY allows any AI provider; free only, no paid keys.

## 1. What was tested

Harness: `/tmp/model_test.mjs` (rerunnable; reads the API key + project ID
from `~/workspace/latihsnbt/.env.local`, never prints them). Each call uses
the EXACT product prompt from `src/lib/ai.ts` `buildQuestionPrompt`, the
app's `responseSchema`, a 60s timeout, and ~13s pacing (5 req/min ceiling).
Output is parsed with the app's own `parseGeneratedQuestionsText` and scored
with the app's own `validateQuestionSet` (VALID / INVALID / INCONCLUSIVE).

| Config | Subtests (3 questions each) | Calls |
|---|---|---|
| `gemini-4-hydrogen`, ThinkingLevel LOW (baseline) | matematika, penalaran-umum, pengetahuan-kuantitatif | 3 |
| `gemini-4-neon`, ThinkingLevel LOW | same 3 subtests | 3 |
| `gemini-4-hydrogen`, ThinkingLevel HIGH | same 3 subtests | 3 |
| `gemini-3.8-flash`, ThinkingLevel LOW (known bad) | same 3 subtests | 3 |

Total requested: 36 questions (9 per config). Total calls: 12.

## 2. Result: NO valid-rate data — all calls blocked by App Check

| Config | Valid / parsed | Latency | Error |
|---|---|---|---|
| hydrogen / LOW (baseline) | 0 / 0 | — | HTTP 401 ×3 |
| neon / LOW | 0 / 0 | — | HTTP 401 ×3 |
| hydrogen / HIGH | 0 / 0 | — | HTTP 401 ×3 |
| 3.8-flash / LOW | 0 / 0 | — | HTTP 401 ×3 |

Every call returned the same error in 301–758 ms (rejection time, not model
time):

```json
{ "error": { "code": 401, "message": "Firebase App Check token is invalid.", "status": "UNAUTHENTICATED" } }
```

The blocker is per-service, not per-model (neon and 3.8-flash fail identically).
No question was generated, so no valid rate, no latency, and no model
comparison could be measured. **No recommendation can be made from live
data until this is unblocked.**

## 3. Why it is blocked (verified)

- The Firebase AI Logic SDK (`firebase/ai`, GoogleAIBackend) calls
  `https://firebasevertexai.googleapis.com/v1beta/projects/<project>/models/<model>:generateContent`
  with header `x-goog-api-key`. When App Check is initialised in the app,
  the SDK also sends `X-Firebase-AppCheck`. This project enforces App Check
  for AI Logic (enforced automatically since early July 2026, per Firebase
  docs) — a call without a valid App Check token is rejected with 401.
- The Firebase web API key cannot be used against the raw Gemini Developer
  API either: `generativelanguage.googleapis.com/v1beta/models` returns
  HTTP 403 `PERMISSION_DENIED` ("Permission denied on the service") — the
  key is restricted to Firebase services.
- No non-Firebase API key exists on this machine (checked env vars and
  config files 1 Dec 2026: no Groq / OpenRouter / Gemini / Hugging Face key).

## 4. How to unblock the test (pick one)

1. **App Check debug token (fastest, no new account).** Re-run the harness
   with the registered debug token in the environment:
   `FIREBASE_APPCHECK_DEBUG_TOKEN=<token> node /tmp/model_test.mjs`.
   The token must be the one registered in the Firebase console for project
   `latih-snbt` (App Check > Manage debug tokens). The harness never prints
   it. Without it, every call 401s.
2. **Google AI Studio key (new key, still free).** The user creates an API
   key at AI Studio (Google account, no billing, no card). That key calls
   the Gemini Developer API directly (`generativelanguage.googleapis.com`),
   bypassing Firebase App Check — same models, different transport. The
   harness would need its endpoint swapped to the Gemini API URL.
3. **Browser run.** Run the fork's dev server and drive a tryout in a
   browser where the App Check debug flow is already registered. Slowest
   and most manual; only if (1) and (2) are unavailable.

## 5. Prior data (project history, NOT from this run)

- `gemini-4-hydrogen` + ThinkingLevel LOW: valid rate ~33%, answers in
  ~25s (verified live 27 Nov 2026). Current production model.
- `gemini-3.8-flash`: 3 timeouts, 0 questions within 60s (Nov 2026).
- `gemini-3.5-flash-lite` (and the Lite line): valid rate 27% (n=30) —
  BANNED for this project.
- App limit observed in production: 5 req/min (matches hydrogen's published
  5 RPM free tier).

**Provisional recommendation (pending a live test): keep hydrogen/LOW as
the default.** The prime alternate to test once unblocked is
`gemini-4-neon` — same Gemini 4 free-tier family as hydrogen (Firebase docs
group "Hydrogen, Neon" vs paid "Argon, Carbon"), so it is the only other
current-generation free model on Firebase AI Logic. Argon/Carbon are paid
tier; 2.5-series models are "technically supported but not recommended" per
Firebase docs.

## 6. Free non-Firebase options (researched 1 Dec 2026, NOT tested)

No keys exist for any of these yet; each needs the user to create a free
account + API key (no card). Limits are secondary-source figures — verify
in the provider console before building on them.

| Provider | Free models for text generation | Free limits (per account/org) | What is needed |
|---|---|---|---|
| **Gemini API direct (AI Studio key)** | `gemini-4-hydrogen` (5 RPM, 20 RPD), `gemini-3.8-flash` (5 RPM, 20 RPD), `gemini-3.5-flash-lite` (10 RPM, 500 RPD); older `gemini-2.5-flash` 15 RPM / 1,500 RPD | Per project+model; resets midnight PT; no card | Google account + API key from AI Studio |
| **Groq** | `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` (chat/reasoning) | 30 RPM, 1,000 RPD, 8,000 TPM, 200,000 TPD per model; no card | GroqCloud account + API key. Llama 3.1/3.3 left the free tier 16 Aug 2026 (Enterprise now) |
| **OpenRouter** | Any model ID ending in `:free` (lineup rotates; recent: `google/gemma-4-31b-it:free`, `nvidia/nemotron-3-super:free`, `openrouter/free` router) | 20 RPM, **50 requests/day** if <$10 credits ever bought (1,000/day only after a $10 purchase — that purchase would break the free-only rule); no card | OpenRouter account + API key (email or GitHub signup) |

Notes:
- OpenRouter's 50/day cap is the binding constraint for a live app (one
  tryout = 1–2 calls; 50 calls/day ≈ 25–50 students/day). Groq's 1,000/day
  and Gemini's 20/day (hydrogen) are the opposite ends — Groq is the most
  generous free tier, hydrogen the tightest.
- All three are OpenAI-compatible (Groq, OpenRouter) or have a simple REST
  API (Gemini), so swapping the fork's AI call to any of them is a small
  change in `src/lib/ai.ts` — but the fork currently has no key for any of
  them, so none could be tested today.
- Structured output: Gemini API supports `responseMimeType: application/json`
  + `responseSchema` (same as the app uses). Groq and OpenRouter support
  JSON mode / structured outputs via their OpenAI-compatible endpoints, but
  schema enforcement is weaker — the app's validator would need to stay as
  the gate.

## 7. Fork hygiene (before SLAY submission)

- The fork's README still references #BuildHybridAI and names
  `gemini-3.8-flash` as the cloud model (stale — the code uses hydrogen).
  Update it for SLAY before submitting.
- The original repo (`zukinex/latihsnbt`) and its Vercel deployment were
  NOT touched by any step in this work.
- No Vercel deployment and no Devpost submission were made for the fork.

## 8. Run 2 — direct Gemini API via AI Studio key (1 Dec 2026 ~23:00 WIB)

**What changed first:** the fork no longer calls Firebase AI Logic at
all. `src/app/api/generate-questions/route.ts` (new) calls
`generativelanguage.googleapis.com generateContent` with `GEMINI_API_KEY`
from the server env; `src/lib/ai.ts` calls that route instead of the
Firebase SDK, and `src/lib/gemini.ts` (new) holds the free-model
allowlist, the default model, and the plain JSON schemas. The validator
(`src/lib/validation.ts`) is UNCHANGED — still the gate: only VALID
questions reach the student, invalid/inconclusive are regenerated once
then replaced from the Verified Bank. Verified by 219 unit tests
(incl. 10 route tests), `tsc --noEmit`, and `next build` — all green.

**Test protocol:** the EXACT product prompt (`buildQuestionPrompt`,
matematika, subtopics from `SUBTESTS`) + the EXACT response schema
(`QUESTION_JSON_SCHEMA`), 60s per-attempt timeout, app retry policy
(500/503 retried max 3x, backoff 2s/4s; timeout and 429 never retried),
~13s pacing between models, stop on 429. Harness:
`/tmp/slay_gemini_call.py` (calls via the vault key) +
`/tmp/slay_print_prompt.ts` (prompt/schema from product code).

**Result: NO valid-rate data — no model ever returned a question.**

| Model | Calls | Outcome |
|---|---|---|
| `gemini-4-hydrogen` (5 soal) | 2 attempts | 503 "high demand" (12.1s), then socket timeout (64.3s) |
| `gemini-4-hydrogen` (3 soal, diagnostic) | 1 attempt | Socket timeout (60.1s) |
| `gemini-4-neon` (5 soal) | 1 attempt | 429 — free-tier quota **limit: 0** on this key |

**Neon is DISQUALIFIED, decisively:** the 429 body lists every
free-tier neon metric at limit 0 (requests/day, requests/min, input
tokens/day, input tokens/min — "retry in 15h46m" does not help when the
limit itself is 0). Neon can never answer with this free key, so it was
removed from the route's allowlist (`GEMINI_FREE_MODELS` is now
hydrogen only; the route 400s on neon). Argon/Carbon stay banned (paid).

**Hydrogen is INCONCLUSIVE, not beaten:** 0 questions came back, so
there is nothing to score — the valid rate is undefined, not 0%.
Three timeouts (5, 5, and 3 questions) plus one 503 "high demand"
mean the service was slow/overloaded during this window, not that the
model writes bad questions. Note the 3-question timeout is NOT a batch
size effect (the same protocol answered in ~25s via Firebase on 27
Nov). It is also NOT the test path: a warm `list_models` call through
the same path takes 0.78s.

**Default model: hydrogen stays.** No clear winner exists (no data),
so `CLOUD_MODEL` remains `gemini-4-hydrogen` on the prior live evidence
(27 Nov: ~33% valid, ~25s for 3 questions via Firebase).

**Open risk:** if hydrogen via the direct API consistently needs more
than the product's 60s per-attempt timeout, tryouts would always time
out and fall back to the bank. Re-test on a non-overload day, or from
the deployed Vercel app (direct Google latency, no test harness), before
treating the 60s budget as sufficient for this transport. Total live
generate calls used today: 6 (well inside the ~20/day hydrogen figure,
secondary source).
