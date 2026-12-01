// Server-side Groq generation for the SLAY fork.
//
// POST /api/generate-questions-groq
//   Body: { prompt: string, model?: "openai/gpt-oss-20b" |
//           "openai/gpt-oss-120b", schema?: "questions" | "plan" }
//   Returns { text: string } — the model's raw JSON text, in the shape the
//   client's parser (parseGeneratedQuestionsText) and deterministic
//   validator (validateQuestionSet) expect. The route does NO validation
//   of the questions itself: the validator stays the gate, client-side,
//   exactly as before. Invalid questions are still rejected there and
//   replaced from the Verified Question Bank.
//
//   The schema field is accepted for API compatibility with the client
//   (it sends "questions" or "plan"), but the Groq transport does not
//   enforce a JSON Schema: the product prompt itself carries the exact
//   shape, and the call asks for a JSON object. The parser and the
//   validator still gate everything downstream.
//
// GET /api/generate-questions-groq
//   Returns { configured: boolean } — true only when the server has a
//   GROQ_API_KEY. The client uses this to decide AI mode vs sample mode.
//   It reveals nothing about the key.
//
// The API key lives in the server environment (GROQ_API_KEY) and is
// never sent to the client, never logged, and never included in any
// response. Only the two free gpt-oss models are accepted; anything else
// is a 400 (qwen/qwen3.8-27b measured 0/4 valid on 1 Dec 2026 and is not
// allowed). Upstream errors keep their status ([429 ...] stays 429, so
// the client's retry policy treats quota exhaustion as never-retried).
//
// Same-origin guard: a request that carries an Origin header from
// another host is refused (403). The browser always sends the app's own
// Origin; a missing Origin (curl, server-to-server) is allowed.

import { NextResponse, type NextRequest } from "next/server";
import {
  callGroqChatCompletions,
  GROQ_FREE_MODELS,
  GROQ_MODEL,
  isAllowedGroqModel,
} from "../../../lib/groq";

export const dynamic = "force-dynamic";

const MAX_PROMPT_CHARS = 20_000;

function isSameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.get("host");
  } catch {
    return false;
  }
}

function errorResponse(status: number, message: string): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({
    configured: Boolean(process.env.GROQ_API_KEY?.trim()),
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!isSameOrigin(req)) {
    return errorResponse(403, "[403 Forbidden] Cross-origin generation is not allowed.");
  }
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    return errorResponse(
      503,
      "[503 Service Unavailable] GROQ_API_KEY is not configured on the server.",
    );
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorResponse(400, "[400 Bad Request] Request body is not valid JSON.");
  }
  const input = body as { prompt?: unknown; model?: unknown; schema?: unknown };
  if (typeof input.prompt !== "string" || input.prompt.trim().length === 0) {
    return errorResponse(400, "[400 Bad Request] prompt must be a non-empty string.");
  }
  if (input.prompt.length > MAX_PROMPT_CHARS) {
    return errorResponse(400, "[400 Bad Request] prompt is too long.");
  }
  const model = input.model === undefined ? GROQ_MODEL : input.model;
  if (!isAllowedGroqModel(model)) {
    return errorResponse(
      400,
      `[400 Bad Request] model must be one of the free models: ${GROQ_FREE_MODELS.join(", ")}.`,
    );
  }
  try {
    const text = await callGroqChatCompletions({
      prompt: input.prompt,
      model,
      apiKey,
      signal: req.signal,
    });
    return NextResponse.json({ text });
  } catch (error) {
    // The helper's message already carries "[status ...]"; keep the
    // upstream status so the client's retry policy sees the real one.
    const message = error instanceof Error ? error.message : "[503 Service Unavailable] Unknown error.";
    const match = message.match(/^\[(\d{3})\b/);
    const status = match ? Number(match[1]) : 503;
    return errorResponse(status >= 400 && status < 600 ? status : 503, message);
  }
}
