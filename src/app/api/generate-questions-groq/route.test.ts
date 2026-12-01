// Tests for the server-side Groq generation route
// (src/app/api/generate-questions-groq/route.ts): key handling, model
// allowlist, same-origin guard, upstream error passthrough, and the
// json_object → plain-text fallback on a 400 json_validate_failed. The
// upstream Groq call is mocked at the fetch boundary; the key is a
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
      choices: [{ message: { content: text } }],
    }),
  };
}

function upstreamError(status: number, statusText: string, message: string, code?: string) {
  return {
    ok: false,
    status,
    statusText,
    json: async () => ({ error: { message, code } }),
  };
}

function postRequest(body: unknown, headers?: Record<string, string>): NextRequest {
  return new NextRequest("http://localhost/api/generate-questions-groq", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(headers ?? {}) },
    body: JSON.stringify(body),
  });
}

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

describe("GET /api/generate-questions-groq", () => {
  it("reports not configured without a key", async () => {
    delete process.env.GROQ_API_KEY;
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ configured: false });
  });

  it("reports configured with a key, without revealing it", async () => {
    process.env.GROQ_API_KEY = "test-key-value";
    const res = await GET();
    const data = await res.json();
    expect(data).toEqual({ configured: true });
    expect(JSON.stringify(data)).not.toContain("test-key-value");
  });
});

describe("POST /api/generate-questions-groq", () => {
  beforeEach(() => {
    process.env.GROQ_API_KEY = "test-key-value";
    fetchMock.mockReset();
  });

  afterEach(() => {
    delete process.env.GROQ_API_KEY;
  });

  it("returns the model's text and calls the free model", async () => {
    fetchMock.mockResolvedValue(upstreamOk(UPSTREAM_TEXT));
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal", model: "openai/gpt-oss-20b" }));
    expect(res.status).toBe(200);
    const data = (await res.json()) as { text?: string };
    expect(data.text).toBe(UPSTREAM_TEXT);
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string; headers: Record<string, string> }];
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    const sent = JSON.parse(init.body) as { model?: string; response_format?: { type?: string } };
    expect(sent.model).toBe("openai/gpt-oss-20b");
    expect(sent.response_format?.type).toBe("json_object");
    expect(init.headers.Authorization).toBe("Bearer test-key-value");
    // The key goes to Groq only, never back to the client.
    expect(JSON.stringify(data)).not.toContain("test-key-value");
  });

  it("defaults to the fork's default model when none is given", async () => {
    fetchMock.mockResolvedValue(upstreamOk(UPSTREAM_TEXT));
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal" }));
    expect(res.status).toBe(200);
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    const sent = JSON.parse(init.body) as { model?: string };
    expect(sent.model).toBe("openai/gpt-oss-20b");
  });

  it("503s when the server key is missing", async () => {
    delete process.env.GROQ_API_KEY;
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal" }));
    expect(res.status).toBe(503);
    const data = (await res.json()) as { error?: string };
    expect(data.error).toContain("[503");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("400s on an unknown model", async () => {
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal", model: "openai/gpt-5" }));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("400s on qwen: it measured 0/4 valid on 1 Dec 2026, so it is not allowed", async () => {
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal", model: "qwen/qwen3.8-27b" }));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("400s on an empty prompt", async () => {
    const res = await POST(postRequest({ prompt: "   " }));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("retries once in plain-text mode when json_object validation fails", async () => {
    fetchMock
      .mockResolvedValueOnce(
        upstreamError(400, "Bad Request", "Failed to generate JSON.", "json_validate_failed"),
      )
      .mockResolvedValueOnce(upstreamOk(UPSTREAM_TEXT));
    const res = await POST(postRequest({ prompt: "Buatkan 1 soal" }));
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, secondInit] = fetchMock.mock.calls[1] as [string, { body: string }];
    const sent = JSON.parse(secondInit.body) as { response_format?: unknown };
    expect(sent.response_format).toBeUndefined();
    const data = (await res.json()) as { text?: string };
    expect(data.text).toBe(UPSTREAM_TEXT);
  });

  it("passes a 429 through with its status, so the client never retries it", async () => {
    fetchMock.mockResolvedValue(
      upstreamError(429, "Too Many Requests", "Rate limit reached"),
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
