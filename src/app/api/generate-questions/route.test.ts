// Tests for the server-side generation route
// (src/app/api/generate-questions/route.ts): key handling, model
// allowlist, same-origin guard, and upstream error passthrough. The
// upstream Gemini call is mocked at the fetch boundary; the key is a
// fake test value, never a real credential.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, POST } from "./route";

const UPSTREAM_TEXT = JSON.stringify({
  questions: [
    {
      text: "Rata-rata dari 4, 6, 8, dan 10 adalah berapa?",
      options: ["6", "7", "8", "9"],
      answerIndex: 1,
      subtopic: "Statistika",
      explanation: "Jumlahnya 4 + 6 + 8 + 10 = 28. Rata-rata = 28 / 4 = 7.",
    },
  ],
});

function upstreamOk(text: string) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => ({
      candidates: [{ content: { parts: [{ text }] } }],
    }),
  };
}

function upstreamError(status: number, statusText: string, message: string) {
  return {
    ok: false,
    status,
    statusText,
    json: async () => ({ error: { message } }),
  };
}

function postRequest(body: unknown, headers?: Record<string, string>): NextRequest {
  return new NextRequest("http://localhost/api/generate-questions", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(headers ?? {}) },
    body: JSON.stringify(body),
  });
}

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

describe("GET /api/generate-questions", () => {
  it("reports not configured without a key", async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ configured: false });
  });

  it("reports configured with a key, without revealing it", async () => {
    process.env.GEMINI_API_KEY = "test-key-value";
    const res = await GET();
    const data = await res.json();
    expect(data).toEqual({ configured: true });
    expect(JSON.stringify(data)).not.toContain("test-key-value");
  });
});

describe("POST /api/generate-questions", () => {
  beforeEach(() => {
    process.env.GEMINI_API_KEY = "test-key-value";
    fetchMock.mockReset();
  });

  afterEach(() => {
    delete process.env.GEMINI_API_KEY;
  });

  it("returns the model's text and calls the free model", async () => {
    fetchMock.mockResolvedValue(upstreamOk(UPSTREAM_TEXT));
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal", model: "gemini-4-hydrogen" }));
    expect(res.status).toBe(200);
    const data = (await res.json()) as { text?: string };
    expect(data.text).toBe(UPSTREAM_TEXT);
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(url).toContain("generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent");
    const sent = JSON.parse(init.body) as { generationConfig?: { responseSchema?: unknown } };
    expect(sent.generationConfig?.responseSchema).toBeDefined();
    // The key goes to Google only, never back to the client.
    expect(JSON.stringify(data)).not.toContain("test-key-value");
  });

  it("defaults to the fork's default model when none is given", async () => {
    fetchMock.mockResolvedValue(upstreamOk(UPSTREAM_TEXT));
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal" }));
    expect(res.status).toBe(200);
    const [url] = fetchMock.mock.calls[0] as [string, unknown];
    expect(url).toContain("gemini-4-hydrogen:generateContent");
  });

  it("503s when the server key is missing", async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal" }));
    expect(res.status).toBe(503);
    const data = (await res.json()) as { error?: string };
    expect(data.error).toContain("[503");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("400s on a paid or unknown model", async () => {
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal", model: "gemini-4-argon" }));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("400s on neon: its free-tier quota on this key is 0, so it can never answer", async () => {
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal", model: "gemini-4-neon" }));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("400s on an empty prompt", async () => {
    const res = await POST(postRequest({ prompt: "   " }));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes a 429 through with its status, so the client never retries it", async () => {
    fetchMock.mockResolvedValue(
      upstreamError(429, "Too Many Requests", "Generate content requests per day limit exceeded"),
    );
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal" }));
    expect(res.status).toBe(429);
    const data = (await res.json()) as { error?: string };
    expect(data.error).toContain("[429");
  });

  it("403s a cross-origin request", async () => {
    fetchMock.mockResolvedValue(upstreamOk(UPSTREAM_TEXT));
    const res = await POST(
      postRequest({ prompt: "Buatkan 1 soal" }, { Origin: "https://evil.example" }),
    );
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
