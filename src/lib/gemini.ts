// Direct Gemini Developer API (Google AI Studio key) — server-side only.
//
// The SLAY fork does NOT use Firebase AI Logic: that project enforces App
// Check (a server-side / harness call has no valid App Check token, so
// every call 401s) and shares its quota with the #BuildHybridAI original.
// The fork calls generativelanguage.googleapis.com directly with its own
// GEMINI_API_KEY, so its quota is separate.
//
// This module holds the free-model allowlist, the fork's default cloud
// model, the plain JSON schemas the API needs, and the single server-side
// generateContent call. The API key itself is NEVER stored here: the
// route handler reads it from process.env.GEMINI_API_KEY and passes it
// in as an argument. Nothing in this file logs a key or a request URL.

/** Free Gemini models usable with this key. Hydrogen is the only one:
 *  neon's free-tier quota on this key is 0 (verified live 1 Dec 2026 —
 *  the API returns 429 "limit: 0" for every free-tier neon metric), so
 *  neon can never answer here. Argon/Carbon are paid and are NOT
 *  allowed. 2.5-series and Lite are banned for this project (known-bad
 *  / low valid rate). */
export const GEMINI_FREE_MODELS = ["gemini-4-hydrogen"] as const;

export type GeminiFreeModel = (typeof GEMINI_FREE_MODELS)[number];

/**
 * The fork's default cloud model. Hydrogen is the incumbent (verified
 * live 2026-11-27, ~33% valid, ~25s for 3 questions via Firebase) and
 * the only free model with a nonzero quota on this key. Neon was the
 * challenger but is disqualified: free-tier quota 0 (see above).
 */
export const CLOUD_MODEL: GeminiFreeModel = "gemini-4-hydrogen";

export function isAllowedGeminiModel(model: unknown): model is GeminiFreeModel {
  return (
    typeof model === "string" &&
    (GEMINI_FREE_MODELS as readonly string[]).includes(model)
  );
}

/** The question schema, as plain JSON Schema for the Gemini API. It
 *  matches the Firebase Schema object the original used: an object with
 *  a "questions" array; each question has text, 4-5 options, one
 *  answerIndex, a subtopic label, and an explanation. The client parser
 *  (parseGeneratedQuestionsText) and the deterministic validator
 *  (validateQuestionSet) consume exactly this shape. */
export const QUESTION_JSON_SCHEMA = {
  type: "OBJECT",
  properties: {
    questions: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          text: { type: "STRING" },
          options: { type: "ARRAY", items: { type: "STRING" } },
          answerIndex: { type: "NUMBER" },
          subtopic: { type: "STRING" },
          explanation: { type: "STRING" },
        },
        required: ["text", "options", "answerIndex", "subtopic", "explanation"],
      },
    },
  },
  required: ["questions"],
} as const;

/** The 7-day drill-plan schema, as plain JSON Schema for the Gemini API.
 *  Matches the Firebase Schema object the original used. */
export const DRILL_PLAN_JSON_SCHEMA = {
  type: "OBJECT",
  properties: {
    days: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          day: { type: "NUMBER" },
          subtopic: { type: "STRING" },
          focus: { type: "STRING" },
          target: { type: "STRING" },
        },
        required: ["day", "subtopic", "focus", "target"],
      },
    },
  },
  required: ["days"],
} as const;

export type GeminiSchemaKind = "questions" | "plan";

export function schemaFor(kind: GeminiSchemaKind) {
  return kind === "plan" ? DRILL_PLAN_JSON_SCHEMA : QUESTION_JSON_SCHEMA;
}

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

/**
 * Call the Gemini Developer API's generateContent and return the model's
 * text. Server-side only: the caller supplies the API key (from the
 * server environment), which is sent as a query parameter, the way the
 * Gemini API reads it. The key is never logged and never returned.
 *
 * Errors carry the upstream HTTP status in brackets, e.g. "[429 Too Many
 * Requests] ...", so the caller's retry policy can tell a retryable
 * 500/503 from a never-retried 429/400/403. A 200 with no candidate text
 * is reported as a 503 (empty answer), not a success.
 */
export async function callGeminiGenerateContent(args: {
  prompt: string;
  model: GeminiFreeModel;
  schema: GeminiSchemaKind;
  apiKey: string;
  signal?: AbortSignal;
}): Promise<string> {
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(args.model)}:generateContent?key=${encodeURIComponent(args.apiKey)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: args.prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schemaFor(args.schema),
        // LOW keeps responses inside the 60s call timeout (same choice
        // as the original's Firebase ThinkingLevel.LOW).
        thinkingConfig: { thinkingLevel: "LOW" },
      },
    }),
    signal: args.signal,
  });
  if (!res.ok) {
    let detail = "";
    try {
      const body = (await res.json()) as { error?: { message?: unknown } };
      if (typeof body?.error?.message === "string") detail = body.error.message;
    } catch {
      // Unparseable error body: the status alone is the message.
    }
    throw new Error(`[${res.status} ${res.statusText}]${detail ? ` ${detail}` : ""}`);
  }
  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: unknown }[] } }[];
  };
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const text = parts.map((p) => (typeof p.text === "string" ? p.text : "")).join("");
  if (text.length === 0) {
    throw new Error("[503 Service Unavailable] Gemini API returned no text.");
  }
  return text;
}
