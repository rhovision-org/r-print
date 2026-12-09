import { describe, expect, it } from "vitest";
import {
  ConfigError,
  DecodeError,
  DeployFailed,
  DeployRejected,
  HttpTransport,
  ProcessedTimeout,
  classifyAdmission,
  waitFinalized,
  waitProcessed,
  type NodeTransport,
} from "../lib/node-client";

interface Call {
  url: string;
  init?: RequestInit;
}

function response(status: number, body: string, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
    headers: { get: (key: string) => headers[key.toLowerCase()] ?? null },
  } as unknown as Response;
}

function fakeFetch(
  replies: Array<Response | ((call: Call) => Response)>,
  calls: Call[],
): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    const call = { url, init };
    calls.push(call);
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (!reply) throw new Error("no reply configured");
    return typeof reply === "function" ? reply(call) : reply;
  }) as unknown as typeof fetch;
}

describe("HttpTransport", () => {
  it("reads status and height", async () => {
    const calls: Call[] = [];
    const transport = new HttpTransport(
      "http://node/",
      fakeFetch(
        [response(200, JSON.stringify({ networkId: "n", shardId: "/root", latestBlockNumber: 4 }))],
        calls,
      ),
    );
    expect(await transport.height()).toBe(4);
    expect(calls[0]?.url).toBe("http://node/api/v1/status");
  });

  it("posts a bare JSON string to explore-deploy", async () => {
    const calls: Call[] = [];
    const transport = new HttpTransport(
      "http://node",
      fakeFetch(
        [
          response(
            200,
            JSON.stringify({
              expr: [{ ExprString: { data: "ok" } }],
              block: { blockHash: "b", blockNumber: 1 },
              replySource: "firstPrivateName",
            }),
          ),
        ],
        calls,
      ),
    );
    const result = await transport.explore("Nil");
    expect(JSON.parse(String(calls[0]?.init?.body))).toBe("Nil");
    expect(result.replySource).toBe("firstPrivateName");
  });

  it("submits the exact signed body and treats duplicate as accepted", async () => {
    const calls: Call[] = [];
    const transport = new HttpTransport(
      "http://node",
      fakeFetch([response(200, '"id"'), response(400, "duplicate deploy")], calls),
    );
    await transport.submit({ term: "Nil" });
    await transport.submit({ term: "Nil" });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ term: "Nil" });
  });

  it("throws DeployRejected for a real rejection", async () => {
    const transport = new HttpTransport(
      "http://node",
      fakeFetch([response(400, "bad signature")], []),
    );
    await expect(transport.submit({})).rejects.toBeInstanceOf(DeployRejected);
  });

  it("decodes deploy status variants and finality", async () => {
    const calls: Call[] = [];
    const transport = new HttpTransport(
      "http://node",
      fakeFetch(
        [
          response(
            200,
            JSON.stringify({
              ProcessedWithSuccess: {
                deployResult: [],
                block: { blockHash: "b", blockNumber: 1 },
              },
            }),
          ),
          response(200, "true"),
        ],
        calls,
      ),
    );
    const status = await transport.deployStatus("id");
    expect("ProcessedWithSuccess" in status).toBe(true);
    expect(await transport.isFinalized("b")).toBe(true);
  });

  it("retries a retryable read", async () => {
    const calls: Call[] = [];
    const transport = new HttpTransport(
      "http://node",
      fakeFetch([response(503, "busy"), response(200, "true")], calls),
    );
    expect(await transport.isFinalized("b")).toBe(true);
    expect(calls).toHaveLength(2);
  }, 5_000);

  it("calls the ambient fetch with the global receiver", async () => {
    const original = globalThis.fetch;
    const receivers: unknown[] = [];
    globalThis.fetch = function (this: unknown) {
      receivers.push(this);
      return Promise.resolve(
        response(200, JSON.stringify({ latestBlockNumber: 9 })),
      );
    } as typeof fetch;
    try {
      const transport = new HttpTransport("http://node");
      expect(await transport.height()).toBe(9);
      expect(receivers).toHaveLength(1);
      expect(receivers[0]).toBe(globalThis);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("rejects an empty node URL", () => {
    expect(() => new HttpTransport("  ")).toThrow(ConfigError);
  });
});

describe("waitFinalized", () => {
  it("polls until the block is final", async () => {
    let calls = 0;
    const transport = {
      isFinalized: async () => {
        calls += 1;
        return calls > 1;
      },
    } as unknown as NodeTransport;
    await waitFinalized(transport, "deploy", "block", 5_000);
    expect(calls).toBeGreaterThan(1);
  });

  it("keeps polling through a failed finality read", async () => {
    let calls = 0;
    const transport = {
      isFinalized: async () => {
        calls += 1;
        if (calls < 3) throw new Error("503 unavailable");
        return true;
      },
    } as unknown as NodeTransport;
    await waitFinalized(transport, "deploy", "block", 5_000);
    expect(calls).toBe(3);
  });

  it("never reports finality when every read fails", async () => {
    const transport = {
      isFinalized: async () => {
        throw new Error("503 unavailable");
      },
    } as unknown as NodeTransport;
    await expect(waitFinalized(transport, "deploy", "block", 0)).rejects.toBeInstanceOf(
      Error,
    );
  });
});

describe("admission classification", () => {
  it.each([
    "Deploy signature is invalid.",
    "Deploy shardId '/root' is not as expected network shard '/testnet'.",
    "Phlo price 0 is less than minimum price 1.",
    "Deploy validAfterBlockNumber 99 is too far in the future (latest block 4).",
    JSON.stringify("Deploy signature is invalid."),
  ])("treats %s as a definite refusal", (body) => {
    expect(classifyAdmission(400, body)).toBe(true);
  });

  it.each([
    [400, "something went wrong"],
    [409, "Deploy signature is invalid."],
    [429, "busy"],
    [503, "unavailable"],
    [500, "Deploy signature is invalid."],
  ])("keeps status %i / %s ambiguous", (status, body) => {
    expect(classifyAdmission(status, body)).toBe(false);
  });

  it("marks a DeployRejected's certainty", async () => {
    const definite = new HttpTransport(
      "http://node",
      fakeFetch([response(400, "Deploy signature is invalid.")], []),
    );
    await expect(definite.submit({})).rejects.toMatchObject({ definite: true });
    const ambiguous = new HttpTransport(
      "http://node",
      fakeFetch([response(400, "opaque")], []),
    );
    await expect(ambiguous.submit({})).rejects.toMatchObject({ definite: false });
  });

  it("marks a finalized DeployFailed as fee-charged", () => {
    const failure = new DeployFailed("bad", { blockHash: "b", blockNumber: 1 });
    expect(failure.feeCharged).toBe(true);
  });
});

describe("genesis identity", () => {
  it("reads block zero from the range route", async () => {
    const calls: Call[] = [];
    const transport = new HttpTransport(
      "http://node",
      fakeFetch(
        [response(200, JSON.stringify([{ blockNumber: 0, blockHash: "genesis" }]))],
        calls,
      ),
    );
    expect(await transport.genesisBlockHash()).toBe("genesis");
    expect(calls[0]?.url).toBe("http://node/api/blocks/0/0");
    expect(await transport.genesisBlockHash()).toBe("genesis");
    expect(calls).toHaveLength(1);
  });

  it("falls back to 0/1 when 0/0 is empty", async () => {
    const calls: Call[] = [];
    const transport = new HttpTransport(
      "http://node",
      fakeFetch(
        [
          response(200, "[]"),
          response(200, JSON.stringify([{ blockNumber: 0, blockHash: "genesis" }])),
        ],
        calls,
      ),
    );
    expect(await transport.genesisBlockHash()).toBe("genesis");
    expect(calls.map((call) => call.url)).toEqual([
      "http://node/api/blocks/0/0",
      "http://node/api/blocks/0/1",
    ]);
  });

  it("returns null when the node has no genesis route", async () => {
    const transport = new HttpTransport(
      "http://node",
      fakeFetch([response(404, "not found"), response(404, "not found")], []),
    );
    expect(await transport.genesisBlockHash()).toBeNull();
  });

  it("rejects a malformed genesis response", async () => {
    const transport = new HttpTransport(
      "http://node",
      fakeFetch([response(200, "{oops")], []),
    );
    await expect(transport.genesisBlockHash()).rejects.toBeInstanceOf(DecodeError);
  });

  it("rejects a genesis response with no block hash", async () => {
    const transport = new HttpTransport(
      "http://node",
      fakeFetch([response(200, "{}")], []),
    );
    await expect(transport.genesisBlockHash()).rejects.toBeInstanceOf(DecodeError);
  });
});

describe("waitProcessed", () => {
  it("keeps polling through unavailable status reads", async () => {
    let calls = 0;
    const transport = {
      deployStatus: async () => {
        calls += 1;
        if (calls < 3) throw new Error("503 unavailable");
        return {
          ProcessedWithSuccess: {
            deployResult: [],
            block: { blockHash: "b", blockNumber: 1 },
          },
        };
      },
    } as unknown as NodeTransport;
    const status = await waitProcessed(transport, "deploy", 5_000);
    expect("ProcessedWithSuccess" in status).toBe(true);
    expect(calls).toBe(3);
  });

  it("times out rather than reporting a success it never saw", async () => {
    const transport = {
      deployStatus: async () => {
        throw new Error("503 unavailable");
      },
    } as unknown as NodeTransport;
    await expect(waitProcessed(transport, "deploy", 0)).rejects.toBeInstanceOf(
      ProcessedTimeout,
    );
  });
});
