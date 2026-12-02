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

## 9. Run 3 — 3.5 / 3.6 / 3.7-flash via direct Gemini API (1 Dec 2026 ~23:30 WIB)

**Test protocol:** same as Run 2 — the EXACT product prompt
(`buildQuestionPrompt`, matematika, 5 soal, subtopics from `SUBTESTS`)
+ the EXACT response schema (`QUESTION_JSON_SCHEMA`), 60s per-attempt
timeout, app retry policy (500/503 retried max 3x, backoff 2s/4s;
timeout and 429 never retried), ~13s pacing between models, stop on
429. Harness (persistent, survives VM restarts):
`~/workspace/slay-harness/` — `call_model.py` (API call via vault key)
+ `score.mjs` (product parser + validator). Prompt captured from the
product code via a temporary vitest test, deleted immediately after;
`git status` unchanged by the harness run.

**Result: NO valid-rate data again — no model returned a single question.**

| Model | Calls | Outcome |
|---|---|---|
| `gemini-3.5-flash` (5 soal) | 3 attempts | 503 "high demand" ×3 (1.8s, 0.9s, 3.7s) |
| `gemini-3.6-flash` (5 soal) | 3 attempts | 503 "high demand" ×2 (1.3s, 3.3s), then socket timeout (60.4s) |
| `gemini-3.7-flash` (5 soal) | 3 attempts | 503 "high demand" ×3 (8.7s, 5.8s, 2.8s) |

**Reading:** this is a service-wide overload window on the free tier,
not a per-model verdict. Hydrogen (Run 2) plus 3.5/3.6/3.7-flash (Run
3) all failed the same way tonight — 503 "high demand" or 60s
timeouts — so no model can be ranked on question quality yet. One
useful negative finding: none of the three 429'd, so their free-tier
quota on this key is NONZERO (unlike neon's limit 0 in Run 2) — the
blocker tonight is overload, not quota.

**Default model: hydrogen stays.** No clear winner exists (no data),
so `CLOUD_MODEL` remains `gemini-4-hydrogen` on the prior live
evidence (27 Nov: ~33% valid, ~25s for 3 questions via Firebase). No
code change was made and nothing was pushed in this run.

**Total live generate calls today: 15** (Run 2: 6, Run 3: 9 — all
failed before generating, so no successful generations consumed).
**Next step:** re-test the four candidates (hydrogen, 3.5, 3.6,
3.7-flash) in a non-overload window (e.g. morning WIB) before the SLAY
deadline (8 Dec 05:00 WIB); if Gemini free tier stays overloaded,
Groq is the next unblock path (user's "one by one" order: AI Studio
first, then Groq).

## 10. Run 4 — Groq models via direct Groq API (1 Dec 2026 ~23:45 WIB)

**Test protocol:** same prompt + validator as Runs 2–3 — the EXACT
product prompt (`buildQuestionPrompt`, matematika, 5 soal, subtopics
from `SUBTESTS`), 60s per-attempt timeout, app retry policy (500/503
retried max 3x, backoff 2s/4s; timeout and 429 never retried), ~13s
pacing between models, stop on 429. Harness (persistent):
`~/workspace/slay-harness/` — `call_groq.py` (Groq chat completions
via the vault key, `custom.groq`) + `score.mjs` (product parser +
validator). Two Groq-specific transport notes: the call asks for a
JSON object (`response_format: json_object`); on a 400
`json_validate_failed` it falls back once to plain-text mode (the
product parser handles plain JSON text). `max_completion_tokens` is
set to 8192 — without an explicit cap, Groq's default cut two models
off mid-JSON in the first pass (see below).

**Result: the first valid-rate data of the evening — all three Groq
models answered.**

| Model | Latency | Parsed | Valid | Invalid / inconclusive |
|---|---|---|---|---|
| `openai/gpt-oss-120b` | 6.0s (1st attempt, json mode) | 5 | **2/5 (40%)** | 1 invalid (key-explanation-mismatch); 2 inconclusive (correctness-unverifiable) |
| `openai/gpt-oss-20b` | 3.6s (2nd attempt, plain text) | 5 | **3/5 (60%)** | 0 invalid; 2 inconclusive (correctness-unverifiable) |
| `qwen/qwen3.8-27b` | 24.6s (1st attempt, json mode) | 4 | **0/4 (0%)** | 2 invalid (ambiguous-key, key-explanation-mismatch); 2 inconclusive (numeric-unverifiable, correctness-unverifiable) |

**Details worth keeping:**

- gpt-oss-20b first failed json_object mode (400
  `json_validate_failed`, 4.4s), then answered in plain-text mode in
  3.6s and scored 3/5. Its first pass (before the token cap) was also
  truncated mid-JSON at 1,226 bytes — the 8192-token cap fixed that.
- qwen returned only 4 questions (not 5) in 24.6s, and both invalids
  are real quality failures, not transport artefacts — so qwen is
  disqualified on quality, not on quota or overload.
- No 429 appeared for any Groq model: free-tier quota is nonzero for
  all three on this key.
- Total live generate calls today: **22** (Run 2: 6, Run 3: 9, Run 4:
  7 — the two truncated first passes plus five scored calls).

**Decision: Groq becomes the default. `openai/gpt-oss-20b` is the new
`GROQ_MODEL`** — 3/5 valid (60%) beats hydrogen's ~33% baseline and
gpt-oss-120b's 2/5, at 3.6s, far inside the 60s per-attempt budget.
Caveat, stated honestly: the samples are small (n=5 vs n=3 for the
hydrogen baseline, different transport and day), so this is the best
available evidence, not a statistical proof. What tips the decision
is availability as well as rate: Gemini returned zero questions in 15
calls tonight, while Groq answered every call in seconds. The Gemini
route stays in the codebase as an alternative transport
(`/api/generate-questions`, hydrogen); only the default switches.
qwen is excluded from the Groq allowlist (0/4 valid).

**What changed in the fork (pushed):** new `src/lib/groq.ts`
(allowlist 20b + 120b, default 20b, chat-completions caller with the
json→plain-text fallback and the 8192-token cap), new route
`src/app/api/generate-questions-groq` (GET `{configured}` on
`GROQ_API_KEY`, POST with the same guards as the Gemini route),
`src/lib/ai.ts` + `src/app/page.tsx` now use the Groq route and
`GROQ_MODEL`, `VERIFIED_BANK_GENERATORS` accepts the two gpt-oss
names (so fresh valid Groq questions can enter the runtime bank),
`.env.example` documents `GROQ_API_KEY`. The validator
(`validation.ts`) is UNCHANGED — still the gate. Verified by 230 unit
tests (incl. 11 new Groq route tests), `tsc --noEmit`, and `next
build` — all green.

**Vercel step the user must do:** import the repo and set
`GROQ_API_KEY` (Production) alongside the existing `GEMINI_API_KEY`;
the app runs in sample mode until the Groq key is present. The Gemini
key stays as a spare for the alternative route.

## 11. Fallback chain Groq → Gemini → bank, 20s total (1 Dec 2026 ~00:00 WIB)

> SUPERSEDED 2026-12-02: the chain budget was tightened to **10s total**
> per user decision (see §12). This section is the historical record of
> the 20s chain as tested; the numbers below were measured under the
> 20s budget and are kept unchanged.

User decision 2026-12-01: the fork should switch providers
automatically instead of serving bank questions the moment Groq fails.
Total budget for Groq+Gemini is 20 seconds per generation batch.

**How the chain works (`src/lib/ai.ts`, `generateTextViaChain`):**
one AbortController + one 20s timer per batch. Leg 1 is Groq
(gpt-oss-20b via `/api/generate-questions-groq`); on ANY failure
(HTTP error, timeout, network error, bad format) leg 2 is Gemini
(hydrogen via `/api/generate-questions`) with only the time left of
the 20s. If that fails too, the caller falls back to the Verified
Question Bank, exactly as before. Legs are single-attempt — no 500/503
retry inside the chain, because a retry would eat the other leg's
window; the chain itself is the retry (Groq, then Gemini). An abort of
the outer signal (90s batch budget, student cancel) stops the chain
immediately and never tries the next leg. The drill plan still uses
the Groq route only (via `callAiWithRetry`); the chain covers
question generation. The validator (`validation.ts`) is UNCHANGED —
still the gate; only VALID questions reach the student.

**What changed (pushed):** `src/lib/ai.ts` (chain, `AI_CHAIN_TIMEOUT_MS
= 20_000`, `generateTextViaApiRoute` now takes route + model,
`generateBatch` uses the chain, `chainTimeoutMs` test hook on
`generateQuestions`), `src/lib/ai-generation.test.ts` (fetch stub now
forwards URL + signal; 429 test updated to 2 calls — Groq 429 then
Gemini 429 — and 3 new chain tests: Groq fails → Gemini answers;
hanging Groq aborted at the deadline → bank; hanging Gemini aborted
at the deadline → bank). Verified by 233 unit tests (230 + 3 new),
`tsc --noEmit`, and `next build` — all green.

**Live test of the chain (harness `~/workspace/slay-harness/chain_live.py`,
same algorithm against the real provider APIs via the vault keys,
same product prompt — 5 soal matematika — scored with the product
validator; the Next.js routes are thin wrappers around the same
provider calls, and the browser code path itself is covered by the
mocked unit tests above):**

| Scenario | What happened | Total |
|---|---|---|
| S1 normal: Groq gpt-oss-20b | Answered 200 in 8.3s (json mode, 1 attempt); 5 parsed, **0/5 valid** (3 invalid key-explanation-mismatch, 2 inconclusive correctness-unverifiable) | 8.3s |
| S2 fallback: Groq forced fail (invalid model) → Gemini hydrogen | Groq 404 model_not_found in 0.6s → Gemini attempted with the remaining ~19s → 503 "high demand" in 5.0s → bank | 5.6s |
| S3 both fail: Groq invalid model + Gemini invalid model | Groq 404 in 0.4s → Gemini 404 in 0.5s → bank (no AI text) | 0.8s |

All three totals are inside the 20s chain budget. The fallback leg
was genuinely attempted live in S2 (not just in mocks).

**Honest caveats:**

- S1's 0/5 vs Run 4's 3/5 for the same model and the same prompt is
  small-sample variance (n=5): the 60% point estimate is noisy, and
  this batch would have regenerated once for the shortfall, then been
  completed from the bank. What the chain guarantees is availability
  (an answer in seconds), not a valid question every batch — the
  validator still decides what reaches the student.
- The Gemini window is narrow by construction: after a fast Groq
  failure (~1s) Gemini gets ~19s, but a healthy Gemini needs ~25s
  for 3 questions (27 Nov, Firebase), so it rarely finishes in time
  even when it is not overloaded — and tonight it 503s in ~5s
  anyway. In practice the chain is Groq plus the bank, with a narrow
  Gemini window. That matches the user's 20s decision, not a defect
  in the chain.
- Total live generate calls today: **25** (Run 2: 6, Run 3: 9, Run 4:
  7, chain live: 3).

## 12. Chain budget tightened 20s → 10s total (2 Dec 2026 ~00:15 WIB)

User decision 2026-12-02 ("batesi 10 detik aja bro untuk kedua model"):
the whole Groq+Gemini chain now has **10 seconds** per generation
batch, down from 20s.

**What changed:** `AI_CHAIN_TIMEOUT_MS` 20_000 → 10_000 in
`src/lib/ai.ts` (JSDoc + header comment updated; worst case per
`generateQuestions` call is now 20s of AI time — first batch + one
regeneration — still inside the 90s batch budget). Two new tests in
`src/lib/ai-generation.test.ts`: the constant is pinned at 10_000,
and a hanging-Groq test with NO hook override proves the production
default aborts at ~10s (elapsed 9–15s, then bank). The live harness
`~/workspace/slay-harness/chain_live.py` now uses `CHAIN_TIMEOUT_S =
10.0`. The validator (`validation.ts`) is UNCHANGED.

**Verification:** 235/235 unit tests pass (233 + 2 new), `tsc
--noEmit` clean, `next build` succeeds (both routes dynamic).

**Live re-test of the chain under 10s** (same harness, same product
prompt — 5 soal matematika — scored with the product validator;
outputs `chain10_s1/s2/s3_*`):

| Scenario | What happened | Total |
|---|---|---|
| S1 normal: Groq gpt-oss-20b | Answered 200 in 3.3s (json mode, 1 attempt); 5 parsed, **1/5 valid** (2 invalid key-explanation-mismatch, 2 inconclusive correctness-unverifiable) | 3.3s |
| S2 fallback: Groq forced fail (invalid model) → Gemini hydrogen | Groq 404 model_not_found in 0.6s → Gemini attempted with the remaining ~9.4s → 503 "high demand" in 5.5s → bank | 6.1s |
| S3 both fail: Groq invalid model + Gemini invalid model | Groq 404 in 0.6s → Gemini 404 in 0.5s → bank (no AI text) | 1.1s |

All three totals are inside the 10s chain budget. The fallback leg
was genuinely attempted live in S2 (not just in mocks).

**Honest caveats:**

- S1's 1/5 joins Run 4's 3/5 and the 20s chain run's 0/5 for the
  same model and the same prompt: three batches, 3/5, 0/5, 1/5 —
  small-sample variance (n=5) is now confirmed across runs. The 60%
  point estimate is noisy; what the chain guarantees is availability
  (an answer in seconds), not a valid question every batch — the
  validator still decides what reaches the student.
- The Gemini window is now very narrow by design: after a fast Groq
  failure (~0.6s) Gemini gets ~9.4s, but a healthy Gemini needs ~25s
  for 3 questions (27 Nov, Firebase), so it almost never finishes in
  time even when it is not overloaded — and tonight it 503s in ~5.5s
  anyway. In practice the chain is Groq plus the bank, with a very
  narrow Gemini window. That matches the user's 10s decision, not a
  defect in the chain.
- Total live generate calls today: **28** (Run 2: 6, Run 3: 9, Run 4:
  7, chain live 20s: 3, chain live 10s: 3).

## 13. Run 5 — morning retest (2 Dec 2026 ~08:05–08:20 WIB)

**Test protocol:** same as Runs 2–4 — the EXACT product prompt
(`buildQuestionPrompt`, matematika, 5 soal, subtopics from `SUBTESTS`)
+ the EXACT response schema (`QUESTION_JSON_SCHEMA`), 60s per-attempt
timeout, app retry policy (500/503 retried max 3x, backoff 2s/4s;
timeout and 429 never retried), ~13s pacing between models, stop on
429. Harness (persistent): `~/workspace/slay-harness/` —
`call_model.py` (Gemini) + `call_groq.py` (Groq) + `score.mjs`
(product parser + validator). Outputs `run5_*`.

**Result: the morning window did NOT clear the Gemini overload —
but two flash models answered for the first time.**

| Model | Latency | Parsed | Valid | Notes |
|---|---|---|---|---|
| `gemini-4-hydrogen` | — | 0 | — | 503 "high demand" ×2 (3.5s, 1.9s), then socket timeout (60.3s) |
| `gemini-3.5-flash` | 15.1s (1st attempt) | 5 | **2/5 (40%)** | 2 invalid (key-explanation-mismatch); 1 inconclusive (numeric-unverifiable) |
| `gemini-3.6-flash` | 12.7s (1st attempt) | 5 | **2/5 (40%)** | 2 invalid (key-explanation-mismatch); 1 inconclusive (ambiguous-conclusion) |
| `gemini-3.7-flash` | — | 0 | — | 503 "high demand" ×3 (8.0s, 9.5s, 1.7s) |
| `openai/gpt-oss-20b` (Groq) | 4.8s (1st attempt, json mode) | 4 | **1/4 (25%)** | Returned only 4 questions; 1 invalid (key-explanation-mismatch); 2 inconclusive (correctness-unverifiable) |

**Reading:**

- Hydrogen and 3.7-flash are still overloaded at 08:00 WIB — the
  morning window is not a reliable non-overload window for them. No
  valid-rate data for either, same as Runs 2–3.
- 3.5- and 3.6-flash answered on the first attempt (12.7–15.1s) and
  both scored 2/5. That is the first Gemini valid-rate data of the
  whole series — but n=5 each, so it is a noisy point estimate, not a
  ranking.
- gpt-oss-20b's fourth batch (1/4) joins 3/5, 0/5, 1/5: cumulative
  **5/19 (~26%)** across four batches. The Run 4 "60%" was indeed a
  noisy estimate, as warned. 20b still answers every time, in seconds,
  and in json mode on the first attempt this run.
- **Chain-budget consequence:** both flash models answered in
  12.7–15.1s — slower than the 10s chain budget (§12). Even when
  Gemini is healthy, a Gemini leg inside the chain would be aborted
  at 10s before answering. In practice the chain stays Groq + bank;
  Gemini cannot serve as a live fallback leg under a 10s budget.
- No 429 appeared for any model: no quota was hit; the blocker
  remains overload (Gemini) or quality variance (all models).

**Recommendation: keep `openai/gpt-oss-20b` as the default.** No
model beat it decisively: 3.5/3.6-flash at 2/5 (n=5) do not clear
20b's cumulative 5/19 given the noise, and they are 3x slower
(12.7–15.1s vs 4.8s) and unusable inside the 10s chain. Hydrogen
has no valid-rate data at all after 9 failed calls across Runs 2,
3 and 5. No code or default change was made in this run — measuring
only, per the task.

**Total live generate calls: 37** (previous 28 + Run 5: 9 — hydrogen
3, 3.5-flash 1, 3.6-flash 1, 3.7-flash 3, gpt-oss-20b 1). All failed
Gemini calls consumed no successful generations.
