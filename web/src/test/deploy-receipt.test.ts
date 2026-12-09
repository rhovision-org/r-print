import { beforeEach, describe, expect, it } from "vitest";
import {
  BrowserReceiptStore,
  MAX_PENDING_RECEIPTS,
  MemoryReceiptStore,
  RECEIPT_VERSION,
  ReceiptRefused,
  parseDeployReceipt,
  type DeployReceipt,
} from "../lib/deploy-receipt";

function receipt(overrides: Partial<DeployReceipt> = {}): DeployReceipt {
  const deployId = overrides.deployId ?? "ab".repeat(32);
  return {
    schema: RECEIPT_VERSION,
    deployId,
    signature: deployId,
    signedBody: { deployId },
    method: "publishArticle",
    target: "rho:id:publication",
    opId: "op:1",
    signedAt: 1_700_000_000_000,
    chain: {
      nodeUrl: "http://127.0.0.1:40403",
      networkId: "testnet",
      shardId: "/root",
      genesisBlockHash: "cd".repeat(32),
      identitySource: "genesis",
    },
    state: "pending",
    ...overrides,
  };
}

class MapStorage implements Storage {
  protected readonly data = new Map<string, string>();

  get length(): number {
    return this.data.size;
  }

  clear(): void {
    this.data.clear();
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

describe("deploy receipts", () => {
  beforeEach(() => localStorage.clear());

  it("round-trips a receipt through memory", () => {
    const store = new MemoryReceiptStore();
    store.save(receipt());
    expect(store.get("ab".repeat(32))).toMatchObject({
      method: "publishArticle",
      state: "pending",
      chain: { networkId: "testnet", genesisBlockHash: "cd".repeat(32) },
    });
  });

  it("round-trips a receipt through browser storage", () => {
    const store = new BrowserReceiptStore(localStorage);
    store.save(receipt());
    const reloaded = new BrowserReceiptStore(localStorage).get("ab".repeat(32));
    expect(reloaded?.signedBody).toEqual({ deployId: "ab".repeat(32) });
  });

  it("rejects unreadable receipts with a typed refusal", () => {
    const cases: unknown[] = [
      "not an object",
      { ...receipt(), schema: "rprint.deploy-receipt/v0" },
      { ...receipt(), deployId: "" },
      { ...receipt(), signature: "ef".repeat(32) },
      { ...receipt(), signedAt: "now" },
      { ...receipt(), state: "maybe" },
      { ...receipt(), chain: undefined },
      { ...receipt(), chain: { ...receipt().chain, genesisBlockHash: 42 } },
      { ...receipt(), chain: { ...receipt().chain, identitySource: "guess" } },
      { ...receipt(), inclusion: { blockHash: "x" } },
    ];
    for (const value of cases) {
      expect(() => parseDeployReceipt(value)).toThrow(ReceiptRefused);
    }
  });

  it("fails closed when storage rejects the write", () => {
    const storage = new MapStorage();
    storage.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    expect(() => new BrowserReceiptStore(storage).save(receipt())).toThrow(
      /could not keep a note of the signature/,
    );
  });

  it("fails closed when storage silently drops the write", () => {
    const storage = new MapStorage();
    storage.setItem = () => undefined;
    expect(() => new BrowserReceiptStore(storage).save(receipt())).toThrow(
      /did not keep the signed write/,
    );
  });

  it("reports malformed stored receipts while listing pending writes", () => {
    const store = new BrowserReceiptStore(localStorage);
    store.save(receipt());
    localStorage.setItem("rprint.deploy-receipts.v1.broken", "{not json");
    const pending = store.listPending();
    expect(pending).toHaveLength(2);
    expect(pending.find((entry) => entry.deployId === "broken")?.error).toMatch(
      /not readable JSON/,
    );
    expect(pending.find((entry) => entry.deployId === "ab".repeat(32))?.receipt?.state).toBe(
      "pending",
    );
  });

  it("caps pending receipts rather than evicting one silently", () => {
    const store = new MemoryReceiptStore();
    for (let index = 0; index < MAX_PENDING_RECEIPTS; index += 1) {
      store.save(receipt({ deployId: index.toString(16).padStart(64, "0") }));
    }
    expect(() =>
      store.save(receipt({ deployId: "ff".repeat(32) })),
    ).toThrow(/too many signed writes/);
  });

  it("refuses to use browser storage that is unavailable", () => {
    expect(() => new BrowserReceiptStore(null).save(receipt())).toThrow(
      /no durable storage/,
    );
  });
});
