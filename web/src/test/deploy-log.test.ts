import { beforeEach, describe, expect, it } from "vitest";
import { BrowserDeployLog, MemoryDeployLog } from "../lib/deploy-log";
import { RECEIPT_VERSION, type DeployReceipt } from "../lib/deploy-receipt";

function receipt(deployId = "ab".repeat(32)): DeployReceipt {
  return {
    schema: RECEIPT_VERSION,
    deployId,
    signature: deployId,
    signedBody: { deployId },
    method: "addMember",
    target: "rho:id:p",
    signedAt: 1,
    chain: {
      nodeUrl: "http://node",
      networkId: "n",
      shardId: "/root",
      genesisBlockHash: "cd".repeat(32),
      identitySource: "genesis",
    },
    state: "pending",
  };
}

describe("deploy history", () => {
  beforeEach(() => localStorage.clear());

  it("records begin/update and notifies subscribers", () => {
    const log = new MemoryDeployLog();
    let notifications = 0;
    const stop = log.subscribe(() => {
      notifications += 1;
    });
    const id = log.begin({ method: "publishArticle", target: "rho:id:a", opId: "op:1" });
    log.update(id, {
      status: "finalized",
      deployId: "deploy-1",
      blockHash: "block-1",
      blockNumber: 4,
      reply: { ok: true },
    });
    expect(log.list()[0]).toMatchObject({
      method: "publishArticle",
      target: "rho:id:a",
      status: "finalized",
      deployId: "deploy-1",
      blockNumber: 4,
    });
    expect(notifications).toBe(2);
    stop();
    log.clear();
    expect(log.list()).toHaveLength(0);
  });

  it("persists to and reloads from storage", () => {
    const first = new BrowserDeployLog(localStorage);
    const id = first.begin({ method: "addMember", target: "rho:id:p" });
    first.update(id, { status: "refused", reason: "role" });
    const second = new BrowserDeployLog(localStorage);
    expect(second.list()[0]).toMatchObject({ method: "addMember", status: "refused" });
  });

  it("keeps receipts across a reload and lists pending ones", () => {
    const first = new BrowserDeployLog(localStorage);
    first.saveReceipt(receipt());
    const second = new BrowserDeployLog(localStorage);
    expect(second.receiptFor("ab".repeat(32))?.signedBody).toEqual({
      deployId: "ab".repeat(32),
    });
    expect(second.listPendingReceipts()).toHaveLength(1);
  });

  it("drops the signed body when a receipt settles", () => {
    const log = new BrowserDeployLog(localStorage);
    log.saveReceipt(receipt());
    log.settleReceipt({
      ...receipt(),
      state: "finalized",
      reply: { ok: true },
      settledAt: 2,
    });
    const settled = log.receiptFor("ab".repeat(32));
    expect(settled?.state).toBe("finalized");
    expect(settled?.signedBody).toBeUndefined();
    expect(log.listPendingReceipts()).toHaveLength(0);
  });

  it("fails closed on a write when browser storage is unavailable", () => {
    const log = new BrowserDeployLog(null);
    expect(() => log.saveReceipt(receipt())).toThrow(/durable storage/);
  });
});
