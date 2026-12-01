// Integration tests for generateQuestions (ai.ts): validation gate,
// one regeneration for the shortfall only, Verified Bank fallback, soft
// 90s batch budget, and student cancellation.
//
// The server route (/api/generate-questions-groq) is mocked at the fetch
// boundary (no network, no real model). The Verified Question Bank is
// REAL (static audited seed + stubbed localStorage), so these tests
// prove the whole fallback chain end-to-end.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

const mockState = vi.hoisted(() => ({
  route: vi.fn() as Mock<(...args: unknown[]) => Promise<unknown>>,
  prompts: [] as string[],
  models: [] as string[],
  schemas: [] as string[],
}));

// The client sends the prompt, model and schema in the POST body; the
// mock records them and returns whatever the test configured on
// mockState.route (a Response-like object). The URL and init are
// forwarded to the route mock so chain tests can answer per route
// (Groq fails, Gemini answers) and respect the abort signal.
vi.stubGlobal(
  "fetch",
  async (url: unknown, init?: { body?: string; signal?: AbortSignal }) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      prompt?: unknown;
      model?: unknown;
      schema?: unknown;
    };
    mockState.prompts.push(String(body.prompt ?? ""));
    mockState.models.push(String(body.model ?? ""));
    mockState.schemas.push(String(body.schema ?? ""));
    return mockState.route(url, init);
  },
);

// Minimal browser stub for the runtime bank (vitest runs in Node).
const localStore = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = globalThis;
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => localStore.get(k) ?? null,
  setItem: (k: string, v: string) => {
    localStore.set(k, v);
  },
  removeItem: (k: string) => {
    localStore.delete(k);
  },
};

import { AI_CHAIN_TIMEOUT_MS, generateQuestions } from "./ai";
import { sessionInferenceSource } from "./logic";
import type { Question } from "./types";
import { getBankStats } from "./verified-bank";

function routeResponse(questions: Record<string, unknown>[]) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ text: JSON.stringify({ questions }) }),
  };
}

function validMath(id: string, n: number): Record<string, unknown> {
  // Small math questions whose explanation derives exactly the keyed
  // value, so the deterministic validator marks them VALID.
  const fixtures: Record<number, { text: string; options: string[]; answerIndex: number; explanation: string; subtopic: string }> = {
    1: {
      text: "Rata-rata dari 4, 6, 8, dan 10 adalah berapa?",
      options: ["6", "7", "8", "9"],
      answerIndex: 1,
      explanation: "Jumlahnya 4 + 6 + 8 + 10 = 28. Rata-rata = 28 / 4 = 7.",
      subtopic: "Statistika",
    },
    2: {
      text: "Berapakah hasil dari 2 + 3 × 4?",
      options: ["14", "20", "24", "10"],
      answerIndex: 0,
      explanation: "Perkalian dulu: 3 × 4 = 12. Lalu 2 + 12 = 14.",
      subtopic: "Fungsi dan pertumbuhan",
    },
    3: {
      text: "Luas persegi dengan panjang sisi 5 cm adalah berapa?",
      options: ["20", "25", "30", "10"],
      answerIndex: 1,
      explanation: "Luas persegi = s × s = 5 × 5 = 25.",
      subtopic: "Optimasi",
    },
    4: {
      text: "Jika x + 7 = 15, maka nilai x adalah berapa?",
      options: ["7", "8", "9", "22"],
      answerIndex: 1,
      explanation: "x = 15 - 7 = 8.",
      subtopic: "Barisan dan deret",
    },
    5: {
      text: "Setengah dari 36 adalah berapa?",
      options: ["12", "18", "24", "9"],
      answerIndex: 1,
      explanation: "36 / 2 = 18.",
      subtopic: "Statistika",
    },
  };
  const f = fixtures[n];
  return { ...f, id };
}

function invalidMath(id: string): Record<string, unknown> {
  // Key says 8, but the explanation itself derives 7.
  return {
    id,
    text: "Rata-rata dari 4, 6, 8, dan 10 adalah berapa?",
    options: ["6", "7", "8", "9"],
    answerIndex: 2,
    explanation: "Jumlahnya 4 + 6 + 8 + 10 = 28. Rata-rata = 28 / 4 = 7.",
    subtopic: "Statistika",
  };
}

/**
 * A fetch that never answers until its signal aborts — like a real
 * fetch to a hung provider. Rejects with an AbortError on abort, the
 * way fetch does, so the chain's deadline is what unblocks the call.
 */
function hangingRoute(signal?: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error("The operation was aborted.");
      err.name = "AbortError";
      reject(err);
      return;
    }
    signal?.addEventListener(
      "abort",
      () => {
        const err = new Error("The operation was aborted.");
        err.name = "AbortError";
        reject(err);
      },
      { once: true },
    );
  });
}

beforeEach(() => {
  localStore.clear();
  mockState.route.mockReset();
  mockState.prompts.length = 0;
  mockState.models.length = 0;
  mockState.schemas.length = 0;
});

describe("generateQuestions — validation gate and regeneration", () => {
  it("returns an all-valid batch, all verified, nothing from the bank", async () => {
    mockState.route.mockResolvedValue(
      routeResponse([validMath("ai-1", 1), validMath("ai-2", 2), validMath("ai-3", 3)]),
    );
    const stages: string[] = [];
    const set = await generateQuestions("matematika", 3, "tryout", undefined, {
      onProgress: (s) => stages.push(s),
    });
    expect(set.questions).toHaveLength(3);
    expect(set.questions.every((q: Question) => q.verified === true)).toBe(true);
    expect(set.fromBank).toBe(0);
    expect(set.generationFailed).toBe(false);
    expect(mockState.route).toHaveBeenCalledTimes(1);
    // The client sends the fork's default model and the questions schema.
    expect(mockState.models[0]).toBe("openai/gpt-oss-20b");
    expect(mockState.schemas[0]).toBe("questions");
    expect(stages).toEqual(["generating"]);
    // Fresh valid questions are persisted into the runtime bank.
    expect(getBankStats("matematika").runtimeCount).toBe(3);
  });

  it("regenerates exactly once, for the shortfall only", async () => {
    mockState.route
      .mockResolvedValueOnce(
        routeResponse([validMath("ai-1", 1), invalidMath("ai-2"), invalidMath("ai-3")]),
      )
      .mockResolvedValueOnce(routeResponse([validMath("ai-4", 4), validMath("ai-5", 5)]));
    const stages: string[] = [];
    const set = await generateQuestions("matematika", 3, "tryout", undefined, {
      onProgress: (s) => stages.push(s),
    });
    expect(set.questions).toHaveLength(3);
    expect(set.fromBank).toBe(0);
    expect(mockState.route).toHaveBeenCalledTimes(2);
    expect(mockState.prompts[0]).toContain("Buatkan 3 soal");
    expect(mockState.prompts[1]).toContain("Buatkan 2 soal");
    expect(stages).toEqual(["generating", "regenerating"]);
  });

  it("fills from the bank when both generations are all invalid", async () => {
    mockState.route
      .mockResolvedValueOnce(
        routeResponse([invalidMath("ai-1"), invalidMath("ai-2"), invalidMath("ai-3")]),
      )
      .mockResolvedValueOnce(
        routeResponse([invalidMath("ai-4"), invalidMath("ai-5"), invalidMath("ai-6")]),
      );
    const stages: string[] = [];
    const set = await generateQuestions("matematika", 3, "tryout", undefined, {
      onProgress: (s) => stages.push(s),
    });
    expect(set.questions).toHaveLength(3);
    expect(set.fromBank).toBe(3);
    expect(set.questions.every((q: Question) => q.id.startsWith("contoh-"))).toBe(true);
    expect(set.questions.every((q: Question) => q.verified === true)).toBe(true);
    expect(mockState.route).toHaveBeenCalledTimes(2);
    expect(stages).toEqual(["generating", "regenerating", "bank"]);
  });
});

describe("generateQuestions — transport failure and cancellation", () => {
  it("fills from the bank when both legs 429 (Groq 429 → Gemini 429), no retry on either", async () => {
    // A 429 arrives as a resolved Response with ok: false (not a fetch
    // rejection): the route keeps the upstream status. The chain tries
    // Gemini after Groq's 429 — a different provider with its own quota,
    // not a retry of the same call — and when Gemini 429s too, the bank
    // fills in.
    mockState.route.mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({
        error: "[429 Too Many Requests] Generate content requests per day limit exceeded",
      }),
    });
    const set = await generateQuestions("matematika", 3, "tryout");
    expect(set.questions).toHaveLength(3);
    expect(set.fromBank).toBe(3);
    expect(set.generationFailed).toBe(true);
    expect(set.questions.every((q: Question) => q.id.startsWith("contoh-"))).toBe(true);
    // A 429 is never retried on the same leg: one Groq attempt, one
    // Gemini attempt, then the bank.
    expect(mockState.route).toHaveBeenCalledTimes(2);
    expect(mockState.models).toEqual(["openai/gpt-oss-20b", "gemini-4-hydrogen"]);
  });

  it("fills from the bank when the AI output cannot be parsed", async () => {
    mockState.route.mockResolvedValue({
      response: { text: () => "bukan JSON sama sekali", inferenceSource: "IN_CLOUD" },
    });
    const set = await generateQuestions("matematika", 3, "tryout");
    expect(set.questions).toHaveLength(3);
    expect(set.fromBank).toBe(3);
    expect(set.generationFailed).toBe(true);
  });

  it("cancels via an external signal without calling the model", async () => {
    const controller = new AbortController();
    controller.abort();
    const set = await generateQuestions("matematika", 3, "tryout", undefined, {
      signal: controller.signal,
    });
    expect(set.questions).toHaveLength(3);
    expect(set.fromBank).toBe(3);
    expect(set.generationFailed).toBe(true);
    expect(mockState.route).not.toHaveBeenCalled();
  });
});

describe("generateQuestions — provenance and unique IDs (P0-4/P0-7)", () => {
  it("marks fresh AI questions verifiedBy 'validator'", async () => {
    mockState.route.mockResolvedValue(
      routeResponse([validMath("ai-1", 1), validMath("ai-2", 2)]),
    );
    const set = await generateQuestions("matematika", 2, "tryout");
    expect(set.questions).toHaveLength(2);
    expect(set.questions.every((q: Question) => q.verifiedBy === "validator")).toBe(true);
  });

  it("marks bank-filled questions verifiedBy 'audit'", async () => {
    mockState.route
      .mockResolvedValueOnce(routeResponse([invalidMath("ai-1"), invalidMath("ai-2")]))
      .mockResolvedValueOnce(routeResponse([invalidMath("ai-3"), invalidMath("ai-4")]));
    const set = await generateQuestions("matematika", 2, "tryout");
    expect(set.fromBank).toBe(2);
    expect(set.questions.every((q: Question) => q.verifiedBy === "audit")).toBe(true);
  });

  it("gives two separate calls disjoint question IDs (same mock IDs in)", async () => {
    mockState.route.mockResolvedValue(
      routeResponse([validMath("ai-1", 1), validMath("ai-2", 2), validMath("ai-3", 3)]),
    );
    const first = await generateQuestions("matematika", 3, "tryout");
    const second = await generateQuestions("matematika", 3, "tryout");
    const allIds = [...first.questions, ...second.questions].map((q: Question) => q.id);
    expect(new Set(allIds).size).toBe(6);
  });
});

describe("generateQuestions — bank-only subtests (P1-12)", () => {
  it("serves literasi straight from the bank without calling the model", async () => {
    const stages: string[] = [];
    const set = await generateQuestions("literasi", 5, "tryout", undefined, {
      onProgress: (s) => stages.push(s),
    });
    expect(mockState.route).not.toHaveBeenCalled();
    expect(set.bankOnly).toBe(true);
    expect(set.fromBank).toBe(5);
    expect(set.inferenceSource).toBeNull();
    expect(set.questions).toHaveLength(5);
    expect(set.questions.every((q: Question) => q.id.startsWith("contoh-"))).toBe(true);
    expect(set.questions.every((q: Question) => q.verifiedBy === "audit")).toBe(true);
    expect(stages).toEqual(["bank"]);
  });

  it("serves a focused literasi drill from the bank, focus subtopics first", async () => {
    const set = await generateQuestions("literasi", 3, "drill", ["Simpulan"]);
    expect(mockState.route).not.toHaveBeenCalled();
    expect(set.bankOnly).toBe(true);
    expect(set.questions).toHaveLength(3);
    expect(set.questions.every((q: Question) => q.subtopic === "Simpulan")).toBe(true);
  });
});

describe("generateQuestions — cloud-only transport (SLAY fork)", () => {
  // The server route serves every batch from the cloud, so the session
  // source is IN_CLOUD whenever any batch contributes a validated
  // question, and null when none does. ON_DEVICE / MIXED can never occur
  // here — the on-device path of the original is gone in the fork (Nano
  // does not support Indonesian prompts). Every assertion checks the
  // AI-question COUNT in the returned set, not just the mock: a batch
  // that contributes nothing must not colour the session's source.
  function aiCount(set: { questions: Question[] }): number {
    return set.questions.filter((q: Question) => q.source === "ai").length;
  }

  it("both batches contribute → IN_CLOUD", async () => {
    mockState.route
      .mockResolvedValueOnce(
        routeResponse([validMath("ai-1", 1), invalidMath("ai-2"), invalidMath("ai-3")]),
      )
      .mockResolvedValueOnce(routeResponse([validMath("ai-4", 4), validMath("ai-5", 5)]));
    const set = await generateQuestions("matematika", 3, "tryout");
    expect(set.questions).toHaveLength(3);
    expect(set.fromBank).toBe(0);
    expect(aiCount(set)).toBe(3);
    expect(mockState.route).toHaveBeenCalledTimes(2);
    expect(set.inferenceSource).toBe("IN_CLOUD");
  });

  it("first batch contributes nothing, second contributes → IN_CLOUD", async () => {
    mockState.route
      .mockResolvedValueOnce(
        routeResponse([invalidMath("ai-1"), invalidMath("ai-2"), invalidMath("ai-3")]),
      )
      .mockResolvedValueOnce(
        routeResponse([validMath("ai-4", 1), validMath("ai-5", 2), validMath("ai-6", 3)]),
      );
    const set = await generateQuestions("matematika", 3, "tryout");
    expect(aiCount(set)).toBe(3);
    expect(set.fromBank).toBe(0);
    expect(set.inferenceSource).toBe("IN_CLOUD");
  });

  it("first batch contributes, second contributes nothing → IN_CLOUD", async () => {
    mockState.route
      .mockResolvedValueOnce(
        routeResponse([validMath("ai-1", 1), invalidMath("ai-2"), invalidMath("ai-3")]),
      )
      .mockResolvedValueOnce(routeResponse([invalidMath("ai-4"), invalidMath("ai-5")]));
    const set = await generateQuestions("matematika", 3, "tryout");
    expect(aiCount(set)).toBe(1);
    expect(set.fromBank).toBe(2);
    expect(set.inferenceSource).toBe("IN_CLOUD");
  });

  it("both batches contribute nothing → bank fills all, no AI source shown", async () => {
    mockState.route
      .mockResolvedValueOnce(
        routeResponse([invalidMath("ai-1"), invalidMath("ai-2"), invalidMath("ai-3")]),
      )
      .mockResolvedValueOnce(
        routeResponse([invalidMath("ai-4"), invalidMath("ai-5"), invalidMath("ai-6")]),
      );
    const set = await generateQuestions("matematika", 3, "tryout");
    expect(aiCount(set)).toBe(0);
    expect(set.fromBank).toBe(3);
    expect(set.inferenceSource).toBeNull();
    // The display rule agrees: a seed-only session shows no AI source.
    expect(sessionInferenceSource(set.questions, set.inferenceSource)).toBeNull();
  });
});

describe("generateQuestions — Groq→Gemini fallback chain (10s total)", () => {
  // One generation attempt tries Groq first, then Gemini with only the
  // time left of a 10s chain deadline; if both fail, the Verified Bank
  // fills in. The validator still gates everything the chain returns.
  it("pins the production chain deadline at 10 seconds", () => {
    expect(AI_CHAIN_TIMEOUT_MS).toBe(10_000);
  });
  it("falls through to Gemini when Groq fails, and keeps Gemini's valid questions", async () => {
    mockState.route.mockImplementation(async (url: unknown) => {
      if (String(url).includes("generate-questions-groq")) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: "[503 Service Unavailable] Groq is busy" }),
        };
      }
      return routeResponse([validMath("ai-1", 1), validMath("ai-2", 2), validMath("ai-3", 3)]);
    });
    const set = await generateQuestions("matematika", 3, "tryout");
    expect(set.questions).toHaveLength(3);
    expect(set.questions.every((q: Question) => q.verified === true)).toBe(true);
    expect(set.fromBank).toBe(0);
    expect(set.generationFailed).toBe(false);
    expect(set.inferenceSource).toBe("IN_CLOUD");
    expect(mockState.route).toHaveBeenCalledTimes(2);
    expect(mockState.models).toEqual(["openai/gpt-oss-20b", "gemini-4-hydrogen"]);
  });

  it("aborts a hanging Groq call at the chain deadline and falls to the bank", async () => {
    mockState.route.mockImplementation(async (_url: unknown, init?: unknown) => {
      const signal = (init as { signal?: AbortSignal } | undefined)?.signal;
      return hangingRoute(signal);
    });
    const start = Date.now();
    const set = await generateQuestions("matematika", 3, "tryout", undefined, {
      chainTimeoutMs: 100,
    });
    const elapsed = Date.now() - start;
    // The deadline (100ms), not the old 60s per-attempt timeout, ends it.
    expect(elapsed).toBeLessThan(5000);
    expect(set.questions).toHaveLength(3);
    expect(set.fromBank).toBe(3);
    expect(set.generationFailed).toBe(true);
    // Groq hung until the deadline, so there was no time left for Gemini.
    expect(mockState.route).toHaveBeenCalledTimes(1);
    expect(mockState.models).toEqual(["openai/gpt-oss-20b"]);
  });

  it("aborts a hanging Groq call at the 10s production deadline (no hook override)", async () => {
    mockState.route.mockImplementation(async (_url: unknown, init?: unknown) => {
      const signal = (init as { signal?: AbortSignal } | undefined)?.signal;
      return hangingRoute(signal);
    });
    const start = Date.now();
    // No chainTimeoutMs override: the production default (10s) applies.
    const set = await generateQuestions("matematika", 3, "tryout");
    const elapsed = Date.now() - start;
    // The 10s deadline ends it — not the old 20s, and not the 60s
    // per-attempt timeout. Lower bound allows for timer slack.
    expect(elapsed).toBeGreaterThanOrEqual(9000);
    expect(elapsed).toBeLessThan(15000);
    expect(set.questions).toHaveLength(3);
    expect(set.fromBank).toBe(3);
    expect(set.generationFailed).toBe(true);
    expect(mockState.route).toHaveBeenCalledTimes(1);
    expect(mockState.models).toEqual(["openai/gpt-oss-20b"]);
    // The production deadline is 10s, past vitest's 5s default test
    // timeout, so this test carries its own 15s timeout.
  }, 15_000);

  it("gives Gemini only the time left: a hanging Gemini is aborted at the chain deadline", async () => {
    mockState.route.mockImplementation(async (url: unknown, init?: unknown) => {
      if (String(url).includes("generate-questions-groq")) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ error: "[503 Service Unavailable] Groq is busy" }),
        };
      }
      const signal = (init as { signal?: AbortSignal } | undefined)?.signal;
      return hangingRoute(signal);
    });
    const start = Date.now();
    const set = await generateQuestions("matematika", 3, "tryout", undefined, {
      chainTimeoutMs: 150,
    });
    const elapsed = Date.now() - start;
    // The chain waited out its deadline on Gemini, then fell to the bank.
    expect(elapsed).toBeGreaterThanOrEqual(120);
    expect(elapsed).toBeLessThan(5000);
    expect(set.questions).toHaveLength(3);
    expect(set.fromBank).toBe(3);
    expect(set.generationFailed).toBe(true);
    expect(mockState.route).toHaveBeenCalledTimes(2);
    expect(mockState.models).toEqual(["openai/gpt-oss-20b", "gemini-4-hydrogen"]);
  });
});
