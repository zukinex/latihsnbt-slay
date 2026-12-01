// AI generation for the SLAY fork — through the server-side routes,
// with a Groq→Gemini fallback chain (see generateTextViaChain): a
// question batch first tries the Groq route
// (src/app/api/generate-questions-groq, the fork's own free Groq key
// GROQ_API_KEY, server env); on any failure it tries the Gemini route
// (src/app/api/generate-questions, GEMINI_API_KEY, hydrogen) with only
// the time left of one 10s chain deadline; if both fail, the caller
// falls back to the Verified Question Bank. The fork does NOT use
// Firebase AI Logic: that project enforces App Check (a non-browser
// call has no valid token, so every call 401s) and shares its quota
// with the #BuildHybridAI original. The routes are the ONLY way this
// app calls any AI model; the keys never reach the browser.
//
// What does NOT change: every generated question still passes the
// deterministic validator (see validation.ts) before it reaches a
// student. Only VALID questions are kept; INVALID and INCONCLUSIVE are
// regenerated once (shortfall only), then replaced from the Verified
// Question Bank (see verified-bank.ts). The caller is told how many
// questions came from the bank, so the UI can say so honestly.
//
// Notes:
// - The cloud model is GROQ_MODEL (see groq.ts): gpt-oss-20b, the best
//   model measured live 2026-12-01 (3/5 valid, ~4s for 5 questions on
//   the exact product prompt and validator) — see MODEL-TEST-RESULTS.md.
// - The route serves every batch from the cloud, so the session
//   inference source is always "IN_CLOUD" (never on-device). The
//   on-device Nano path of the original is gone in this fork: Nano does
//   not support Indonesian prompts, so it never served a question here.
//   The UI badge ("(cloud)") is honest about that.

import { CLOUD_MODEL } from "./gemini";
import { GROQ_MODEL } from "./groq";
import { t, type Language } from "./i18n";
import { parseGeneratedQuestionsText, shuffle } from "./logic";
import { applyCorrections, getCachedCorrections } from "./reports";
import { sampleQuestionsFor } from "./sample-questions";
import { validateQuestionSet } from "./validation";
import { addVerified, getVerifiedFor } from "./verified-bank";
import { VERIFIED_SAMPLE_IDS } from "./verified-sample-ids";
import {
  DrillPlan,
  InferenceSource,
  Question,
  SessionMode,
  SubtestId,
  SUBTESTS,
  WeaknessEntry,
} from "./types";

export class AiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiError";
  }
}

/** Thrown when an AI call does not finish within the per-attempt timeout. */
export class AiTimeoutError extends Error {
  constructor() {
    super("Permintaan AI melewati batas waktu.");
    this.name = "AiTimeoutError";
  }
}

/**
 * User-facing message when the AI service is overloaded (HTTP 500/503 after
 * all retries). The caller falls back to the verified sample bank and shows
 * this notice. Kept as one exact string so the UI text is stable.
 */
export const AI_OVERLOADED_MESSAGE =
  "AI Google sedang penuh, memakai soal contoh dulu — coba lagi nanti.";

/** English version of AI_OVERLOADED_MESSAGE (UI language "en"). */
export const AI_OVERLOADED_MESSAGE_EN =
  "Google AI is busy right now, using sample questions for now — please try again later.";

/**
 * User-facing message when an AI call never finishes in time. Deliberately
 * different from the overload message: a timeout must NOT claim Google is
 * full — it only says the AI did not answer in time.
 */
export const AI_TIMEOUT_MESSAGE =
  "AI tidak merespons tepat waktu, memakai soal contoh dulu — coba lagi nanti.";

/** English version of AI_TIMEOUT_MESSAGE (UI language "en"). */
export const AI_TIMEOUT_MESSAGE_EN =
  "AI did not answer in time, using sample questions for now — please try again later.";

/** Bounded retry policy for AI calls (approved 2026-11-26). */
export const AI_CALL_MAX_ATTEMPTS = 3;
export const AI_CALL_BACKOFFS_MS = [2000, 4000];
/** Per-attempt timeout for one AI call. Raised 30s → 60s on 2026-11-26:
 *  the controlled live test showed gemini-3.8-flash cannot answer even 3
 *  questions within 30s (timeout at exactly 30.008s, wall 37.3s), while
 *  lite answered 3 questions in ~6s — so 30s is below the model's real
 *  latency in this setup, not a batch-size problem. One 60s experiment
 *  decides whether the model just needs longer; the 90s batch budget
 *  still caps the whole generateQuestions call.
 *  Outcome 2026-11-27: the 60s experiment showed 3.8-flash still cannot
 *  answer (3 timeouts, 0 questions); the model was switched to
 *  gemini-4-hydrogen + ThinkingLevel.LOW, which answered in ~25s. */
export const AI_CALL_TIMEOUT_MS = 60_000;

/**
 * Soft batch budget for one generateQuestions call (approved 2026-11-26):
 * generation + one regeneration must finish within 90 seconds. When the
 * budget expires, the in-flight request is aborted (AbortController) and
 * the questions validated so far are kept and completed from the Verified
 * Question Bank — the student is never left waiting without a limit.
 * Soft: a backoff sleep (max 4s) may overshoot the budget slightly.
 */
export const AI_BATCH_BUDGET_MS = 90_000;

/**
 * Total deadline for one Groq→Gemini chain attempt (user decision
 * 2026-12-02, tightened from 20s): 10 seconds for both legs combined,
 * measured from the attempt's start. Groq runs first; Gemini gets only
 * the time left of the 10s. If both legs fail — or the deadline fires —
 * the caller falls back to the Verified Question Bank, exactly as
 * before.
 *
 * Honest caveat: a healthy Gemini needs ~25s for 3 questions (27 Nov,
 * via Firebase), so in the ~9s window left after a fast Groq failure
 * it almost never answers; in practice the chain is Groq plus the bank,
 * with a very narrow Gemini window. The deadline is per generation
 * batch (first batch and the one regeneration each get their own 10s),
 * so the worst case for one generateQuestions call is 20s of AI time,
 * still inside the 90s batch budget.
 */
export const AI_CHAIN_TIMEOUT_MS = 10_000;

/**
 * True when the error is an HTTP 500/503 from the AI backend (transient
 * overload). The route error carries the status in brackets,
 * e.g. "[500 Internal Server Error] This model is currently experiencing
 * high demand...". ONLY the bracketed status counts — loose phrases such
 * as "high demand" must never trigger a retry on their own (a 403 could
 * carry the same words). Only 500/503 errors are retried; anything else
 * (403, 400, 429, timeout, ...) fails immediately.
 */
export function isRetryableAiError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /\[50[03]\b/.test(message);
}

/** True when the error is a timeout/abort (ours or the SDK's own). */
function isTimeoutError(error: unknown): boolean {
  if (error instanceof AiTimeoutError) return true;
  if (!(error instanceof Error)) return false;
  return (
    error.name === "AbortError" ||
    error.name === "TimeoutError" ||
    /abort|timeout|timed out/i.test(error.message)
  );
}

export interface AiCallOptions {
  maxAttempts?: number;
  backoffsMs?: number[];
  timeoutMs?: number;
  /** Injectable sleep (tests pass a fake that records delays). */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Outer abort signal (e.g. the batch budget, or the student's Cancel
   * button). When it aborts, the in-flight attempt is aborted and the
   * call fails with AiError — it is never retried.
   */
  signal?: AbortSignal;
  /** UI language for user-facing error messages (default "id"). */
  lang?: Language;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Run one AI call with a per-attempt timeout and bounded retries.
 *
 * - Timeout: each attempt gets its own AbortController; a timer aborts it
 *   after `timeoutMs`, and the call is raced against the timer so the
 *   helper never waits on a hung request. The attempt MUST forward the
 *   signal to the SDK call (`model.generateContent(prompt, { timeout,
 *   signal })`) — the SDK aborts the underlying HTTP request on abort, so
 *   no long request keeps running after the timeout. The SDK's own
 *   `timeout` option (default 180s) is set to the same value as a backstop.
 * - Retry: only HTTP 500/503 is retried, at most `maxAttempts` attempts
 *   in total, with exponential backoff between attempts. Every other
 *   error — including a timeout — fails immediately, without retry.
 * - Outer abort: when `options.signal` aborts (batch budget or student
 *   cancel), the in-flight attempt is aborted through its own controller
 *   and the call fails with AiError. It is never retried and never
 *   relabelled as a timeout.
 */
export async function callAiWithRetry<T>(
  attempt: (signal: AbortSignal) => Promise<T>,
  options: AiCallOptions = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? AI_CALL_MAX_ATTEMPTS;
  const backoffs = options.backoffsMs ?? AI_CALL_BACKOFFS_MS;
  const timeoutMs = options.timeoutMs ?? AI_CALL_TIMEOUT_MS;
  const lang = options.lang ?? "id";
  const sleep = options.sleep ?? defaultSleep;
  let lastError: unknown;
  for (let attemptIndex = 0; attemptIndex < maxAttempts; attemptIndex++) {
    // The batch budget (or a student cancel) aborts the whole call.
    if (options.signal?.aborted) {
      throw new AiError(t(lang, "ai.batchAborted"));
    }
    const controller = new AbortController();
    const abortAttempt = () => controller.abort();
    options.signal?.addEventListener("abort", abortAttempt, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new AiTimeoutError());
      }, timeoutMs);
    });
    try {
      const value = await Promise.race([attempt(controller.signal), timeoutPromise]);
      if (timer !== undefined) clearTimeout(timer);
      options.signal?.removeEventListener("abort", abortAttempt);
      return value;
    } catch (error) {
      if (timer !== undefined) clearTimeout(timer);
      options.signal?.removeEventListener("abort", abortAttempt);
      lastError = error;
      // The outer signal (batch budget / cancel) aborts the whole call:
      // never retried, never relabelled as a timeout.
      if (options.signal?.aborted) {
        throw new AiError(t(lang, "ai.batchAborted"));
      }
      // A timeout is not an HTTP 500/503: it fails immediately, never retried.
      if (controller.signal.aborted || isTimeoutError(error)) {
        throw new AiTimeoutError();
      }
      // Only HTTP 500/503 is retried, with backoff, up to maxAttempts.
      if (isRetryableAiError(error) && attemptIndex < maxAttempts - 1) {
        const delay = backoffs[Math.min(attemptIndex, backoffs.length - 1)];
        await sleep(delay);
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

/**
 * Call one server-side generation route with a prompt and return the
 * model's raw JSON text. The route calls its provider API with the
 * fork's own key (server env); the browser never sees the key. The
 * route's error message keeps the upstream "[status ...]" prefix, so a
 * caller can tell a retryable 500/503 from a never-retried 429/400/403.
 * A non-JSON or empty reply is a format error, not a success. The
 * `signal` is forwarded to fetch, so an abort (chain deadline, batch
 * budget, student cancel) rejects the call with an AbortError.
 */
async function generateTextViaApiRoute(
  prompt: string,
  schema: "questions" | "plan",
  signal: AbortSignal,
  lang: Language,
  route: "/api/generate-questions" | "/api/generate-questions-groq",
  model: string,
): Promise<string> {
  let res: Response;
  try {
    res = await fetch(route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, model, schema }),
      signal,
    });
  } catch (error) {
    // A fetch abort surfaces here as an AbortError; let the caller
    // classify it (timeout / outer abort) instead of relabelling it.
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new AiError(t(lang, "ai.badFormat"));
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // Non-JSON error body: fall through to the generic format error.
  }
  if (!res.ok) {
    const message = (data as { error?: unknown } | null)?.error;
    throw new AiError(
      typeof message === "string" && message.length > 0
        ? message
        : t(lang, "ai.badFormat"),
    );
  }
  const text = (data as { text?: unknown } | null)?.text;
  if (typeof text !== "string" || text.length === 0) {
    throw new AiError(t(lang, "ai.badFormat"));
  }
  return text;
}

/**
 * One generation attempt through the Groq→Gemini fallback chain.
 *
 * Leg 1 — Groq (default, gpt-oss-20b). On ANY failure (HTTP error,
 * timeout, network error, bad format) the chain moves to leg 2.
 * Leg 2 — Gemini (hydrogen) with only the time left of one
 * `chainTimeoutMs` deadline measured from this attempt's start. If
 * that fails too, the last error is thrown and the caller falls back
 * to the Verified Question Bank.
 *
 * The deadline is enforced with a single AbortController + timer:
 * both legs share the controller's signal, so a hang on either leg is
 * aborted when the deadline fires and the total can never exceed it
 * (plus timer imprecision of a few ms). Legs are single-attempt — no
 * 500/503 retry inside the chain — because a retry would eat the other
 * leg's window; the chain itself is the retry (Groq, then Gemini).
 *
 * An abort of the outer signal (batch budget or student cancel) stops
 * the chain immediately with AiError and never tries the next leg.
 */
async function generateTextViaChain(
  prompt: string,
  schema: "questions" | "plan",
  outerSignal: AbortSignal | undefined,
  lang: Language,
  chainTimeoutMs: number = AI_CHAIN_TIMEOUT_MS,
): Promise<string> {
  const startedAt = Date.now();
  const remainingMs = () => chainTimeoutMs - (Date.now() - startedAt);
  const chainController = new AbortController();
  const chainTimer = setTimeout(() => chainController.abort(), chainTimeoutMs);
  const abortChain = () => chainController.abort();
  outerSignal?.addEventListener("abort", abortChain, { once: true });
  try {
    if (outerSignal?.aborted) {
      throw new AiError(t(lang, "ai.batchAborted"));
    }
    // Leg 1 — Groq. Any failure falls through to Gemini.
    try {
      return await generateTextViaApiRoute(
        prompt,
        schema,
        chainController.signal,
        lang,
        "/api/generate-questions-groq",
        GROQ_MODEL,
      );
    } catch (groqError) {
      if (outerSignal?.aborted) {
        throw new AiError(t(lang, "ai.batchAborted"));
      }
      if (remainingMs() <= 0) {
        // The chain deadline fired during Groq: no time left for Gemini.
        throw new AiTimeoutError();
      }
      // Leg 2 — Gemini gets only the time left of the chain deadline.
      try {
        return await generateTextViaApiRoute(
          prompt,
          schema,
          chainController.signal,
          lang,
          "/api/generate-questions",
          CLOUD_MODEL,
        );
      } catch (geminiError) {
        if (outerSignal?.aborted) {
          throw new AiError(t(lang, "ai.batchAborted"));
        }
        if (remainingMs() <= 0) {
          throw new AiTimeoutError();
        }
        throw geminiError;
      }
    }
  } finally {
    clearTimeout(chainTimer);
    outerSignal?.removeEventListener("abort", abortChain);
  }
}

/**
 * User-facing message for an AI failure. Overload (500/503 after all retries)
 * says the service is full; a timeout says only that the AI did not answer
 * in time — it must not claim Google is full. Anything else keeps the
 * technical message (the caller shows it in the fallback notice).
 * `lang` selects the message language (default "id").
 */
export function aiFailureMessage(error: unknown, lang: Language = "id"): string {
  if (error instanceof AiTimeoutError)
    return lang === "en" ? AI_TIMEOUT_MESSAGE_EN : AI_TIMEOUT_MESSAGE;
  if (isRetryableAiError(error))
    return lang === "en" ? AI_OVERLOADED_MESSAGE_EN : AI_OVERLOADED_MESSAGE;
  if (lang === "en") {
    return `Failed to call the Gemini API: ${error instanceof Error ? error.message : "unknown error"}`;
  }
  return `Gagal memanggil Groq API: ${error instanceof Error ? error.message : "error tidak diketahui"}`;
}

// The request schemas live in gemini.ts as plain JSON Schema
// (QUESTION_JSON_SCHEMA / DRILL_PLAN_JSON_SCHEMA) — the Gemini route
// sends them to the Gemini API. The Groq route does not send a schema:
// the product prompt itself carries the exact shape, and the Groq call
// asks for a JSON object. The response shape the prompt requests is
// exactly what parseGeneratedQuestionsText and the validator expect.

/**
 * Combine the inference sources of the two generation batches into the
 * session's source. When both batches served from the same source, that
 * source describes the whole session; when they differ, the session is
 * "MIXED" — the second batch's source must never overwrite the first's
 * as if every question came from one source. A missing source on either
 * side leaves the other side standing.
 *
 * CALLER CONTRACT (GPT round 3): only the sources of batches that
 * actually contributed at least one validated question may be passed in.
 * A batch whose questions were all dropped must not colour the session.
 */
function combineInferenceSources(
  first: InferenceSource,
  second: InferenceSource,
): InferenceSource {
  if (first === null) return second;
  if (second === null) return first;
  return first === second ? first : "MIXED";
}

export interface GeneratedSet {
  questions: Question[];
  inferenceSource: InferenceSource;
  /** How many of the returned questions came from the Verified Question Bank. */
  fromBank?: number;
  /** True when the AI generation phase failed and the bank filled the gap. */
  generationFailed?: boolean;
  /** True when the set came straight from the bank because this subtest's
   *  questions cannot pass the deterministic validator (non-numeric
   *  subtests): no AI call was made at all. */
  bankOnly?: boolean;
}

/** Loading stages reported to the UI while a session is being generated. */
export type GenerationStage = "generating" | "regenerating" | "bank";

/** The product prompt for one generation batch, verbatim. Exported so
 *  the model test harness uses the EXACT prompt the app sends (no copy
 *  that can drift). `batchCount` is the number of questions this batch
 *  asks for — the first batch asks for `count`, a regeneration asks
 *  only for the shortfall.
 */
export function buildQuestionPrompt(subtest: SubtestId, batchCount: number, topics: string[]): string {
  const info = SUBTESTS[subtest];
  // Literasi Inggris: bacaan, pertanyaan, dan pilihan jawaban dalam Bahasa
  // Inggris; pembahasan tetap Bahasa Indonesia (konsisten dengan UI app).
  const isEnglish = subtest === "literasi-inggris";
  return [
    isEnglish
      ? `Buatkan ${batchCount} soal latihan gaya SNBT untuk subtes "${info.name}" in English (passage, question, and options in English; the explanation in Bahasa Indonesia).`
      : `Buatkan ${batchCount} soal latihan gaya SNBT untuk subtes "${info.name}" dalam Bahasa Indonesia.`,
    `Soal harus ORISINAL (tulis sendiri, jangan menyalin soal SNBT asli).`,
    `TINGKAT KESULITAN: soal untuk siswa SMA kelas 12 yang bersiap menghadapi SNBT (UTBK) — setara ujian masuk perguruan tinggi negeri. Setiap soal harus membutuhkan minimal dua langkah penalaran. JANGAN membuat soal aritmetika satu langkah (misalnya menghitung harga barang atau luas bangun sederhana) — itu level SD, bukan SNBT.`,
    `Untuk Penalaran Matematika: penalaran kuantitatif multi-langkah — interpretasi tabel/data, peluang dan kombinatorika, fungsi dan pertumbuhan, sistem persamaan dan optimasi, barisan dan deret.`,
    `Untuk Literasi Bahasa Indonesia: sertakan teks bacaan 150-250 kata bergaya akademik/populer ilmiah; pertanyaan harus menuntut inferensi, evaluasi argumen, sikap penulis, simpulan, atau hubungan antarparagraf — bukan sekadar mencari ide pokok yang tertulis eksplisit.`,
    `Untuk Penalaran Umum: pola bilangan dan huruf, analogi, silogisme dan kesimpulan logis (termasuk mengenali kesimpulan yang tidak dapat dipastikan dari premisnya), serta penalaran kuantitatif — setiap soal harus membutuhkan minimal dua langkah penalaran.`,
    `Untuk Pengetahuan dan Pemahaman Umum: makna kata dalam konteks (sinonim/antonim), fakta dan informasi umum yang benar dan dapat diverifikasi; JANGAN membuat soal hafalan yang jawabannya tidak dapat dipastikan atau diperdebatkan.`,
    `Untuk Pemahaman Bacaan dan Menulis: sertakan teks bacaan 150-250 kata; pertanyaan tentang gagasan utama, kalimat yang tidak relevan, urutan kalimat yang logis, atau perbaikan kalimat (kalimat efektif, pilihan kata yang tepat, menghilangkan kerancuan dan pengulangan).`,
    `Untuk Pengetahuan Kuantitatif: bilangan (FPB/KPK, pangkat, sisa pembagian), aljabar (persamaan, nilai mutlak, fungsi), geometri dan pengukuran (luas, volume, Pythagoras), data dan peluang — setiap soal harus membutuhkan minimal dua langkah penalaran.`,
    `Untuk Literasi dalam Bahasa Inggris: sertakan teks bacaan 150-250 kata dalam Bahasa Inggris; pertanyaan tentang main idea, inference, vocabulary in context, atau author's purpose — tulis teks bacaan, pertanyaan, dan pilihan jawaban dalam Bahasa Inggris, tetapi pembahasan (explanation) dalam Bahasa Indonesia.`,
    `Sebar soal ke subtopik berikut: ${topics.join(", ")}.`,
    `Setiap soal: teks soal yang jelas, 4 sampai 5 pilihan jawaban, satu kunci jawaban yang benar, label subtopik (salah satu dari daftar di atas), dan pembahasan tertulis yang menjelaskan cara mendapatkan jawabannya.`,
    `Jawab HANYA dengan JSON sesuai skema: {"questions": [{"text": "...", "options": ["...", "...", "...", "..."], "answerIndex": 0, "subtopic": "...", "explanation": "..."}]}.`,
  ].join(" ");
}

/**
 * Generate `count` ORIGINAL SNBT-style questions for a subtest via the
 * server-side Gemini route. Questions are generated live — never copied from real SNBT
 * questions (those belong to SNPMB and are not freely published).
 * `focusSubtopics` narrows generation to specific subtopics (used by the
 * drill plan's per-day drills).
 *
 * Pipeline (approved 2026-11-26):
 *   0. Non-numeric subtests (literasi, bacaan-menulis, literasi-inggris,
 *      pengetahuan-umum) skip AI generation entirely: the deterministic
 *      validator can never return VALID for them, so two generation calls
 *      would be wasted. They are served straight from the Verified Bank
 *      (bankOnly: true, no AI call, inferenceSource null).
 *   1. Generate one batch through the Groq→Gemini chain (10s total
 *      per attempt: Groq first, Gemini only with the time left), parse
 *      it, and validate every question with the deterministic validator.
 *      Only VALID questions are kept (marked `verified: true`,
 *      `verifiedBy: "validator"`); INVALID and INCONCLUSIVE are dropped.
 *   2. If the batch is short, regenerate ONCE for the shortfall only
 *      (max 2 generations per question in total), while the 90s soft batch
 *      budget remains. The session inferenceSource is the source shared by
 *      both batches, or "MIXED" when the batches differ — never the second
 *      batch's source presented as if it served the whole session. Only
 *      batches that contribute at least one validated question count
 *      toward it; a batch whose questions are all dropped is ignored.
 *   3. Fill any remaining shortfall from the Verified Question Bank
 *      (audited seed + validator-approved AI questions), preferring the
 *      focus subtopics when a drill targets them.
 *   4. Throws AiError only when nothing — not even the bank — can supply
 *      a question. The caller then shows the safe failure message; it
 *      must NOT fall back to unvalidated questions.
 *
 * Subtopic distribution is requested in the prompt ("Sebar soal ke subtopik
 * berikut") but NOT enforced: a batch may skew to one subtopic and still be
 * VALID, and the weakness map only covers subtopics that appear in the
 * answers. Do not claim the questions are evenly spread.
 */
export async function generateQuestions(
  subtest: SubtestId,
  count: number,
  mode: SessionMode,
  focusSubtopics?: string[],
  options?: {
    /** Loading-stage callback for the UI (generating/regenerating/bank). */
    onProgress?: (stage: GenerationStage) => void;
    /** External abort (the UI Cancel button). Aborts the batch like the budget does. */
    signal?: AbortSignal;
    /** UI language for user-facing error messages (default "id"). */
    lang?: Language;
    /** Test hook: total deadline for one Groq→Gemini chain attempt
     *  (default AI_CHAIN_TIMEOUT_MS). Production always uses the default. */
    chainTimeoutMs?: number;
  },
): Promise<GeneratedSet> {
  const info = SUBTESTS[subtest];
  const lang = options?.lang ?? "id";
  const topics = focusSubtopics && focusSubtopics.length > 0 ? focusSubtopics : info.subtopics;
  const report = (stage: GenerationStage) => options?.onProgress?.(stage);

  // Non-numeric subtests can never produce a VALID AI question (their keys
  // are not numbers), so generating would burn two AI calls for zero valid
  // questions. Serve the Verified Bank directly — no AI call at all.
  if (!info.numericQuestions) {
    report("bank");
    const bank = getVerifiedFor(subtest, count, new Set(), focusSubtopics);
    if (bank.length === 0) {
      throw new AiError(t(lang, "ai.bankEmpty"));
    }
    return { questions: bank, inferenceSource: null, fromBank: bank.length, bankOnly: true };
  }

  // A per-call random token in every generated ID: Date.now() alone can
  // collide when two sessions start in the same millisecond, and the bank
  // and the report dedup both key on ID — two different questions must
  // never share one.
  const batchToken = Math.random().toString(36).slice(2, 8);

  const generateBatch = async (
    batchCount: number,
    signal: AbortSignal,
    idSuffix: string,
  ): Promise<{ questions: Question[]; inferenceSource: InferenceSource }> => {
    const prompt = buildQuestionPrompt(subtest, batchCount, topics);
    // The chain serves every batch from the cloud, so its source is
    // always IN_CLOUD. The parse + validate steps below are unchanged:
    // the validator is still the gate, and only VALID questions are kept.
    const text = await generateTextViaChain(
      prompt,
      "questions",
      signal,
      lang,
      options?.chainTimeoutMs,
    );
    const parsed = parseGeneratedQuestionsText(
      text,
      subtest,
      "ai",
      `ai-${subtest}-${Date.now()}-${batchToken}-${idSuffix}`,
    );
    if (!parsed || parsed.length === 0) {
      throw new AiError(t(lang, "ai.badFormat"));
    }
    return { questions: parsed, inferenceSource: "IN_CLOUD" };
  };

  // Soft 90s batch budget: aborts the in-flight request when it expires.
  // The student's Cancel button aborts through the same controller.
  const batchDeadline = Date.now() + AI_BATCH_BUDGET_MS;
  const batchController = new AbortController();
  const budgetTimer = setTimeout(() => batchController.abort(), AI_BATCH_BUDGET_MS);
  if (options?.signal?.aborted) batchController.abort();
  options?.signal?.addEventListener("abort", () => batchController.abort(), { once: true });

  let inferenceSource: InferenceSource = null;
  let generationFailed = false;
  let valid: Question[] = [];
  try {
    report("generating");
    const first = await generateBatch(count, batchController.signal, "a");
    const firstValid = validateQuestionSet(first.questions).valid.map((q) => ({
      ...q,
      verified: true,
      verifiedBy: "validator" as const,
    }));
    valid = firstValid;
    // A batch counts toward the session's inference source only when it
    // actually contributes at least one validated question: a batch whose
    // questions are all dropped must not colour the session (GPT round 3
    // edge case — e.g. an all-invalid first batch must not turn a session
    // whose valid questions all came from the second batch into MIXED).
    if (firstValid.length > 0) inferenceSource = first.inferenceSource;
    // One regeneration, for the shortfall only, while budget remains.
    const shortfall = count - valid.length;
    if (shortfall > 0 && Date.now() < batchDeadline && !batchController.signal.aborted) {
      report("regenerating");
      const second = await generateBatch(shortfall, batchController.signal, "b");
      const secondValid = validateQuestionSet(second.questions).valid.map((q) => ({
        ...q,
        verified: true,
        verifiedBy: "validator" as const,
      }));
      if (secondValid.length > 0) {
        inferenceSource = combineInferenceSources(inferenceSource, second.inferenceSource);
      }
      valid = [...valid, ...secondValid];
    }
  } catch (e) {
    // Any generation failure (overload, timeout, budget abort, cancel,
    // unparseable output): keep the valid questions collected so far and
    // complete from the Verified Question Bank below. Log the technical
    // detail; the user-facing message comes from the caller.
    generationFailed = true;
    if (e instanceof AiTimeoutError || isRetryableAiError(e)) {
      console.error("LatihSNBT AI failure:", e instanceof Error ? e.message : e);
    }
  } finally {
    clearTimeout(budgetTimer);
  }

  // Fill the remaining shortfall from the Verified Question Bank (audited
  // seed + validator-approved AI questions). Never an unvalidated question.
  // A focused drill's bank fill prefers its focus subtopics (P1-11).
  let fromBank = 0;
  const shortfall = count - valid.length;
  if (shortfall > 0) {
    report("bank");
    const bank = getVerifiedFor(
      subtest,
      shortfall,
      new Set(valid.map((q) => q.id)),
      focusSubtopics,
    );
    fromBank = bank.length;
    valid = [...valid, ...bank];
  }
  if (valid.length === 0) {
    throw new AiError(t(lang, "ai.bankEmpty"));
  }
  // Persist freshly validated AI questions into the runtime bank (best
  // effort, capped at 200) so the bank grows with verified variety.
  // addVerified re-validates, so a question that somehow lost its VALID
  // verdict is refused here as well.
  for (const q of valid) {
    if (q.source === "ai") {
      addVerified(q, { generator: GROQ_MODEL, difficulty: "SNBT" });
    }
  }
  return {
    questions: applyCorrections(valid.slice(0, count), getCachedCorrections()),
    inferenceSource,
    fromBank,
    generationFailed,
  };
}

// --- 7-day drill plan (cloud) ---

function isValidPlanJson(raw: unknown): raw is { days: unknown[] } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const days = (raw as { days?: unknown }).days;
  if (!Array.isArray(days) || days.length !== 7) return false;
  return days.every((d) => {
    if (typeof d !== "object" || d === null) return false;
    const o = d as Record<string, unknown>;
    return (
      typeof o.day === "number" &&
      typeof o.subtopic === "string" &&
      o.subtopic.length > 0 &&
      typeof o.focus === "string" &&
      o.focus.length > 0 &&
      typeof o.target === "string" &&
      o.target.length > 0
    );
  });
}

/**
 * Ask the cloud model to turn a weakness map into a 7-day drill plan.
 * Returns null on any failure — the caller uses the deterministic fallback
 * (buildDrillPlanFallback) and labels it honestly.
 * `lang` is the language of the plan's focus/target sentences (default
 * "id"). Subtopic names are ALWAYS written exactly as listed in the
 * weakness map (Indonesian exam terms) — never translated — because the
 * "Start drill" button matches on the exact subtopic string.
 */
export async function generateDrillPlan(
  subtest: SubtestId,
  weakness: WeaknessEntry[],
  lang: Language = "id",
): Promise<DrillPlan | null> {
  const weakLines = weakness
    .map((w) => `- ${w.subtopic}: ${w.correct}/${w.total} benar (${w.percent}%)`)
    .join("\n");
  const prompt = [
    `Seorang pelajar baru saja menyelesaikan tryout subtes "${SUBTESTS[subtest].name}" (SNBT).`,
    `Peta kelemahannya per subtopik:\n${weakLines}`,
    lang === "en"
      ? `Build a 7-day drill plan in English: days 1-6 focus on the weakest subtopics (one subtopic per day, repeats allowed), day 7 is a full retest. Write each subtopic name EXACTLY as listed in the weakness map above (Indonesian exam terms — do NOT translate them).`
      : `Buatkan rencana latihan 7 hari dalam Bahasa Indonesia: hari 1-6 fokus ke subtopik terlemah (satu subtopik per hari, boleh diulang), hari 7 adalah tryout ulang.`,
    `Setiap hari: nomor hari (1-7), subtopik, satu kalimat fokus latihan, dan satu target konkret (misal "Kerjakan 5 soal drill Aljabar").`,
    `Jawab HANYA dengan JSON sesuai skema: {"days": [{"day": 1, "subtopic": "...", "focus": "...", "target": "..."}]}.`,
  ].join(" ");
  try {
    const text = await callAiWithRetry((signal) =>
      generateTextViaApiRoute(
        prompt,
        "plan",
        signal,
        lang,
        "/api/generate-questions-groq",
        GROQ_MODEL,
      ),
    );
    const cleaned = text
      .replace(/```json\s*/gi, "")
      .replace(/```\s*/g, "")
      .trim();
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start === -1 || end === -1) return null;
    const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
    if (!isValidPlanJson(parsed)) return null;
    const days = (parsed.days as Record<string, unknown>[]).map((d) => ({
      day: d.day as number,
      subtopic: d.subtopic as string,
      focus: d.focus as string,
      target: d.target as string,
    }));
    return { source: "ai", days, inferenceSource: "IN_CLOUD" };
  } catch {
    return null;
  }
}

/** Sample-question fallback set for a subtest (used when the Gemini API
 *  is not configured or AI generation fails). Always labelled "Soal contoh".
 * Returns a shuffled subset of `count` questions so a drill does not always
 * show the same first questions; when `focusSubtopics` is given (per-topic
 * drills), questions of those subtopics come first, then the rest fill up
 * to `count`. */
export function sampleSet(
  subtest: SubtestId,
  count: number,
  focusSubtopics?: string[],
): GeneratedSet {
  const all = sampleQuestionsFor(subtest);
  const focus =
    focusSubtopics && focusSubtopics.length > 0
      ? shuffle(all.filter((q) => focusSubtopics.includes(q.subtopic)))
      : [];
  const rest = shuffle(all.filter((q) => !focusSubtopics?.includes(q.subtopic)));
  // Only questions in the audited seed list are marked verified (provenance
  // "audit"). A sample that a future audit removes from the seed is still
  // served in unconfigured mode, but without the verified badge.
  const verifiedIds = new Set(VERIFIED_SAMPLE_IDS);
  const questions = [...focus, ...rest].slice(0, count).map((q) => {
    const isVerified = verifiedIds.has(q.id);
    return isVerified
      ? { ...q, verified: true, verifiedBy: "audit" as const }
      : { ...q, verified: false };
  });
  return {
    questions: applyCorrections(questions, getCachedCorrections()),
    inferenceSource: null,
  };
}

