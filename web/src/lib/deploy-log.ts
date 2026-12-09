/** A local deploy history and the durable receipts that outlive it.
 *
 * The history is a convenience view. The receipts are the recovery contract: one
 * key per signed deploy, written before the POST and kept until its inclusion
 * finalizes on the chain that signed it.
 */

import {
  BrowserReceiptStore,
  MemoryReceiptStore,
  type DeployChainIdentity,
  type DeployReceipt,
  type PendingReceipt,
  type ReceiptInclusion,
  type ReceiptState,
  type ReceiptStore,
} from "./deploy-receipt";
import { newOpId } from "./op";

export type DeployRecordStatus = "pending" | "finalized" | "refused" | "failed";

export interface DeployRecord {
  id: string;
  method: string;
  target: string;
  opId?: string;
  startedAt: number;
  status: DeployRecordStatus;
  deployId?: string;
  blockHash?: string;
  blockNumber?: number;
  reason?: string;
  error?: string;
  reply?: unknown;
  /** A compact copy of the receipt view; never the signed body. */
  receiptState?: ReceiptState;
  chain?: DeployChainIdentity;
  inclusion?: ReceiptInclusion;
  feeCharged?: boolean;
}

export interface DeployInput {
  method: string;
  target: string;
  opId?: string;
}

export interface DeployLog {
  begin(input: DeployInput): string;
  update(id: string, patch: Partial<DeployRecord>): void;
  list(): DeployRecord[];
  clear(): void;
  subscribe(listener: () => void): () => void;
  /** Persist a signed receipt. Throws `ReceiptRefused` if it cannot be kept. */
  saveReceipt(receipt: DeployReceipt): void;
  receiptFor(deployId: string): DeployReceipt | null;
  listPendingReceipts(): PendingReceipt[];
  /** Write a terminal receipt without its signed body. */
  settleReceipt(receipt: DeployReceipt): void;
  /** Drop a receipt that was never submitted (there is nothing to recover). */
  removeReceipt(deployId: string): void;
}

const LIMIT = 100;
const STORAGE_KEY = "rprint.deploys.v1";

/** In-memory history; the Node live script uses this. */
export class MemoryDeployLog implements DeployLog {
  protected records: DeployRecord[] = [];
  protected readonly receipts: ReceiptStore = new MemoryReceiptStore();
  private listeners = new Set<() => void>();

  begin(input: DeployInput): string {
    const record: DeployRecord = {
      id: newOpId("deploy"),
      method: input.method,
      target: input.target,
      opId: input.opId,
      startedAt: Date.now(),
      status: "pending",
    };
    this.records = [record, ...this.records].slice(0, LIMIT);
    this.changed();
    return record.id;
  }

  update(id: string, patch: Partial<DeployRecord>): void {
    let found = false;
    this.records = this.records.map((record) => {
      if (record.id !== id) return record;
      found = true;
      return { ...record, ...patch, id: record.id };
    });
    if (found) this.changed();
  }

  list(): DeployRecord[] {
    return [...this.records];
  }

  clear(): void {
    this.records = [];
    this.changed();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  saveReceipt(receipt: DeployReceipt): void {
    this.receipts.save(receipt);
  }

  receiptFor(deployId: string): DeployReceipt | null {
    return this.receipts.get(deployId);
  }

  listPendingReceipts(): PendingReceipt[] {
    return this.receipts.listPending();
  }

  settleReceipt(receipt: DeployReceipt): void {
    const { signedBody: _body, ...settled } = receipt;
    this.receipts.save(settled);
  }

  removeReceipt(deployId: string): void {
    this.receipts.remove(deployId);
  }

  protected changed(): void {
    for (const listener of this.listeners) listener();
  }
}

/** History persisted in localStorage when a browser has it.
 *
 * Receipts live in their own keys. When storage is unavailable the history can
 * still be kept in memory, but a live write fails closed because no receipt could
 * be recovered after a reload.
 */
export class BrowserDeployLog extends MemoryDeployLog {
  protected override readonly receipts: ReceiptStore;

  constructor(private readonly storage: Storage | null) {
    super();
    this.receipts = new BrowserReceiptStore(storage);
    try {
      const raw = storage?.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as DeployRecord[];
        if (Array.isArray(parsed)) this.records = parsed.slice(0, LIMIT);
      }
    } catch {
      this.records = [];
    }
  }

  override begin(input: DeployInput): string {
    const id = super.begin(input);
    this.persist();
    return id;
  }

  override update(id: string, patch: Partial<DeployRecord>): void {
    super.update(id, patch);
    this.persist();
  }

  override clear(): void {
    super.clear();
    this.persist();
  }

  private persist(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(this.records));
    } catch {
      // The history is a convenience view. A full storage does not break a
      // deploy; the receipt store is the fail-closed path.
    }
  }
}

export function createBrowserDeployLog(): DeployLog {
  // Reading the `localStorage` accessor itself can throw in a locked-down
  // browser. History may fall back to memory, but receipts must not: a live
  // write with no durable receipt fails closed.
  try {
    if (typeof localStorage === "undefined") return new MemoryDeployLog();
    return new BrowserDeployLog(localStorage);
  } catch {
    return new BrowserDeployLog(null);
  }
}
