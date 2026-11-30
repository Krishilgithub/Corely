import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const create = vi.fn();
const usageCreate = vi.fn();

vi.mock("openai", () => ({
  default: class {
    embeddings = { create };
  },
}));
vi.mock("@/lib/db", () => ({ prisma: { llmUsage: { create: (...args: unknown[]) => usageCreate(...args) } } }));

import { generateEmbeddings, generateEmbedding, EMBEDDING_MODEL, EmbeddingConfigError } from "./embeddings";

const vec = (seed: number) => Array.from({ length: 1536 }, (_, i) => (i === 0 ? seed : 0));
const noSleep = { sleep: () => Promise.resolve() };

function okResponse(inputs: string[], tokens = 10) {
  // Return out of order to prove we sort by index.
  return {
    data: inputs.map((_, i) => ({ index: i, embedding: vec(i) })).reverse(),
    usage: { prompt_tokens: tokens },
  };
}

describe("generateEmbeddings", () => {
  const originalKey = process.env.OPENAI_API_KEY;
  beforeEach(() => {
    process.env.OPENAI_API_KEY = "sk-test";
    create.mockReset();
    usageCreate.mockReset();
    usageCreate.mockResolvedValue({});
  });
  afterEach(() => {
    process.env.OPENAI_API_KEY = originalKey;
  });

  it("sends inputs as one batch, keeps order, records usage", async () => {
    create.mockImplementation(async ({ input }: { input: string[] }) => okResponse(input, 42));
    const out = await generateEmbeddings(["a", "b", "c"], { workspaceId: "ws-1" });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({ model: EMBEDDING_MODEL, input: ["a", "b", "c"] });
    expect(out.map(v => v[0])).toEqual([0, 1, 2]);
    expect(usageCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ workspaceId: "ws-1", feature: "embedding", model: EMBEDDING_MODEL, inputTokens: 42 }),
    });
  });

  it("splits large inputs into several requests", async () => {
    create.mockImplementation(async ({ input }: { input: string[] }) => okResponse(input));
    const texts = Array.from({ length: 600 }, (_, i) => `text ${i}`);
    const out = await generateEmbeddings(texts);
    expect(create.mock.calls.length).toBeGreaterThan(1);
    expect(out).toHaveLength(600);
    expect(usageCreate).not.toHaveBeenCalled(); // no workspace given
  });

  it("fails clearly when OPENAI_API_KEY is missing", async () => {
    delete process.env.OPENAI_API_KEY;
    await expect(generateEmbedding("hello")).rejects.toBeInstanceOf(EmbeddingConfigError);
    await expect(generateEmbedding("hello")).rejects.toThrow(/OPENAI_API_KEY/);
    expect(create).not.toHaveBeenCalled();
  });

  it("never falls back to another model on 403/404", async () => {
    create.mockRejectedValue({ status: 404, message: "model_not_found" });
    await expect(generateEmbeddings(["x"], { retry: noSleep })).rejects.toBeInstanceOf(EmbeddingConfigError);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls.every(c => c[0].model === EMBEDDING_MODEL)).toBe(true);
  });

  it("retries 429 honouring Retry-After, then succeeds", async () => {
    const waits: number[] = [];
    create
      .mockRejectedValueOnce({ status: 429, headers: new Headers({ "retry-after": "2" }) })
      .mockImplementation(async ({ input }: { input: string[] }) => okResponse(input));
    const out = await generateEmbeddings(["x"], { retry: { sleep: async ms => void waits.push(ms) } });
    expect(out).toHaveLength(1);
    expect(waits).toEqual([2000]);
  });

  it("gives up after retries with a clear error", async () => {
    create.mockRejectedValue({ status: 503 });
    await expect(generateEmbeddings(["x"], { retry: { ...noSleep, retries: 2 } })).rejects.toThrow(/service error \(503\)/);
    expect(create).toHaveBeenCalledTimes(3);
  });

  it("rejects vectors of the wrong dimension", async () => {
    create.mockResolvedValue({ data: [{ index: 0, embedding: [1, 2, 3] }], usage: { prompt_tokens: 1 } });
    await expect(generateEmbeddings(["x"])).rejects.toBeInstanceOf(EmbeddingConfigError);
  });
});
