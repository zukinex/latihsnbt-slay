// Direct Groq API — server-side only.
//
// The SLAY fork's default generation transport since 1 Dec 2026 (Run 4):
// Groq answers in seconds while the Gemini free tier is overloaded (all
// four Gemini candidates failed with 503 "high demand" or 60s timeouts
// on 1 Dec), and the best Groq model measured a higher valid rate than
// hydrogen's baseline. The fork calls api.groq.com directly with its own
// GROQ_API_KEY, so its quota is separate from every other project.
//
// This module holds the free-model allowlist, the fork's default Groq
// model, and the single server-side chat-completions call. The API key
// itself is NEVER stored here: the route handler reads it from
// process.env.GROQ_API_KEY and passes it in as an argument. Nothing in
// this file logs a key or a request URL.

/** Free Groq models usable with this key (verified live 1 Dec 2026):
 *  gpt-oss-20b is the default (3/5 valid, ~4s), gpt-oss-120b is the
 *  alternative (2/5 valid, ~6s). qwen/qwen3.8-27b is NOT allowed: 0/4
 *  valid with real quality failures (ambiguous-key,
 *  key-explanation-mismatch) and the slowest latency (24.6s). */
export const GROQ_FREE_MODELS = [
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
] as const;

export type GroqFreeModel = (typeof GROQ_FREE_MODELS)[number];

/**
 * The fork's default cloud model. gpt-oss-20b measured 3/5 valid (60%)
 * on the exact product prompt and validator on 1 Dec 2026 (Run 4),
 * against hydrogen's ~33% baseline (27 Nov, via Firebase) — and it
 * answers in ~4s, far inside the 60s per-attempt budget. Caveat: the
 * samples are small (n=5 vs n=3), so this is the best available
 * evidence, not a statistical proof. The Gemini route stays in the
 * codebase as an alternative transport (see lib/gemini.ts).
 */
export const GROQ_MODEL: GroqFreeModel = "openai/gpt-oss-20b";

export function isAllowedGroqModel(model: unknown): model is GroqFreeModel {
  return (
    typeof model === "string" &&
    (GROQ_FREE_MODELS as readonly string[]).includes(model)
  );
}

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";

/**
 * Call Groq's OpenAI-compatible chat completions and return the model's
 * text. Server-side only: the caller supplies the API key (from the
 * server environment), sent as a Bearer header, the way the Groq API
 * reads it. The key is never logged and never returned.
 *
 * The request asks for a JSON object (response_format json_object);
 * the product prompt itself carries the exact question/plan shape, and
 * the client parser (parseGeneratedQuestionsText) plus the deterministic
 * validator (validateQuestionSet) still gate everything downstream.
 * Groq's json_object mode validates the JSON strictly: on a 400
 * json_validate_failed the call is retried once in plain-text mode
 * (verified live 1 Dec 2026: gpt-oss-20b 400s in json mode, then
 * answers in plain text and scores 3/5).
 *
 * max_completion_tokens is set to 8192: without an explicit cap, Groq's
 * default cut two models off mid-JSON in the first pass. The product's
 * Gemini call sets no cap, so a generous cap keeps the transports
 * comparable.
 *
 * Errors carry the upstream HTTP status in brackets, e.g. "[429 Too Many
 * Requests] ...", so the caller's retry policy can tell a retryable
 * 500/503 from a never-retried 429/400/403. A 200 with no message text
 * is reported as a 503 (empty answer), not a success.
 */
export async function callGroqChatCompletions(args: {
  prompt: string;
  model: GroqFreeModel;
  apiKey: string;
  signal?: AbortSignal;
}): Promise<string> {
  const baseBody = {
    model: args.model,
    messages: [{ role: "user", content: args.prompt }],
    max_completion_tokens: 8192,
  };
  const attempts: Record<string, unknown>[] = [
    { ...baseBody, response_format: { type: "json_object" } },
    { ...baseBody },
  ];
  let lastError: Error | null = null;
  for (let i = 0; i < attempts.length; i++) {
    const res = await fetch(GROQ_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${args.apiKey}`,
      },
      body: JSON.stringify(attempts[i]),
      signal: args.signal,
    });
    if (res.ok) {
      const data = (await res.json()) as {
        choices?: { message?: { content?: unknown } }[];
      };
      const content = data?.choices?.[0]?.message?.content;
      const text = typeof content === "string" ? content : "";
      if (text.length === 0) {
        throw new Error("[503 Service Unavailable] Groq API returned no text.");
      }
      return text;
    }
    let detail = "";
    try {
      const body = (await res.json()) as { error?: { message?: unknown; code?: unknown } };
      if (typeof body?.error?.message === "string") detail = body.error.message;
      // A strict-JSON failure in json_object mode is a request-shape
      // problem, not a model failure: retry once in plain-text mode.
      if (
        i === 0 &&
        res.status === 400 &&
        body?.error?.code === "json_validate_failed"
      ) {
        continue;
      }
    } catch {
      // Unparseable error body: the status alone is the message.
    }
    lastError = new Error(
      `[${res.status} ${res.statusText}]${detail ? ` ${detail}` : ""}`,
    );
    break;
  }
  throw lastError ?? new Error("[503 Service Unavailable] Unknown error.");
}
