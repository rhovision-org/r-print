/** A signed deploy receipt that survives a reload.
 *
 * The receipt is written before the POST and kept until its inclusion block
 * finalizes on the chain that signed it. A malformed or unreadable receipt is a
 * refusal, never a guess: recovery must not invent a deploy id or chain.
 */

export const RECEIPT_VERSION = "rprint.deploy-receipt/v1";
export const RECEIPT_KEY_PREFIX = "rprint.deploy-receipts.v1.";
export const MAX_PENDING_RECEIPTS = 16;

export type ReceiptState =
  | "pending"
  | "finalized"
  | "refused"
  | "failed"
  | "rejected";

export interface DeployChainIdentity {
  nodeUrl: string;
  networkId: string;
  shardId: string;
  /** The block-zero hash, or null when the node has no genesis route. */
  genesisBlockHash: string | null;
  identitySource: "genesis" | "status";
}

export interface ReceiptInclusion {
  blockHash: string;
  blockNumber: number;
  variant: "success" | "error";
}

export interface DeployReceipt {
  schema: typeof RECEIPT_VERSION;
  /** The local history row this receipt belongs to, when there is one. */
  recordId?: string;
  deployId: string;
  /** The signed deploy id. It must equal `deployId`. */
  signature: string;
  /** Present only while pending; dropped when the receipt settles. */
  signedBody?: unknown;
  method: string;
  target: string;
  /** A stable identity for "the same action", computed before signing. */
  dedupeKey?: string;
  opId?: string;
  signedAt: number;
  chain: DeployChainIdentity;
  state: ReceiptState;
  inclusion?: ReceiptInclusion;
  reply?: unknown;
  reason?: string;
  error?: string;
  settledAt?: number;
}

/** A receipt could not be read, validated, or stored. Fail closed. */
export class ReceiptRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReceiptRefused";
  }
}

export type PendingReceipt =
  | { deployId: string; receipt: DeployReceipt; error?: undefined }
  | { deployId: string; receipt?: undefined; error: string };

const STATES: ReceiptState[] = [
  "pending",
  "finalized",
  "refused",
  "failed",
  "rejected",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function requiredString(record: Record<string, unknown>, field: string): string {
  const value = record[field];
  if (typeof value !== "string" || !value) {
    throw new ReceiptRefused(`the saved write has no ${field}`);
  }
  return value;
}

function optionalString(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new ReceiptRefused(`the saved write's ${field} is not text`);
  }
  return value;
}

function chainIdentity(raw: unknown): DeployChainIdentity {
  if (!isRecord(raw)) throw new ReceiptRefused("the saved write has no chain identity");
  const genesis = raw.genesisBlockHash;
  if (genesis !== null && (typeof genesis !== "string" || !genesis)) {
    throw new ReceiptRefused("the saved write's genesis is not a hash");
  }
  const identitySource = raw.identitySource;
  if (identitySource !== "genesis" && identitySource !== "status") {
    throw new ReceiptRefused("the saved write's chain source is unknown");
  }
  return {
    nodeUrl: requiredString(raw, "nodeUrl"),
    networkId: requiredString(raw, "networkId"),
    shardId: requiredString(raw, "shardId"),
    genesisBlockHash: genesis,
    identitySource,
  };
}

function inclusion(raw: unknown): ReceiptInclusion | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) throw new ReceiptRefused("the saved write's inclusion is malformed");
  const blockNumber = raw.blockNumber;
  if (typeof blockNumber !== "number" || !Number.isFinite(blockNumber)) {
    throw new ReceiptRefused("the saved write's inclusion has no block number");
  }
  if (raw.variant !== "success" && raw.variant !== "error") {
    throw new ReceiptRefused("the saved write's inclusion variant is unknown");
  }
  return {
    blockHash: requiredString(raw, "blockHash"),
    blockNumber,
    variant: raw.variant,
  };
}

/** Parse and validate one stored receipt. Throws `ReceiptRefused` on anything odd. */
export function parseDeployReceipt(raw: unknown): DeployReceipt {
  if (!isRecord(raw)) throw new ReceiptRefused("the saved write is not an object");
  if (raw.schema !== RECEIPT_VERSION) {
    throw new ReceiptRefused("the saved write was made by another client version");
  }
  const deployId = requiredString(raw, "deployId");
  const signature = requiredString(raw, "signature");
  if (signature !== deployId) {
    throw new ReceiptRefused("the saved write's signature and deploy id differ");
  }
  const signedAt = raw.signedAt;
  if (typeof signedAt !== "number" || !Number.isFinite(signedAt)) {
    throw new ReceiptRefused("the saved write has no signing time");
  }
  const state = raw.state;
  if (typeof state !== "string" || !STATES.includes(state as ReceiptState)) {
    throw new ReceiptRefused("the saved write's state is unknown");
  }
  const parsed: DeployReceipt = {
    schema: RECEIPT_VERSION,
    deployId,
    signature,
    method: requiredString(raw, "method"),
    target: requiredString(raw, "target"),
    signedAt,
    chain: chainIdentity(raw.chain),
    state: state as ReceiptState,
  };
  const recordId = optionalString(raw, "recordId");
  if (recordId !== undefined) parsed.recordId = recordId;
  const dedupeKey = optionalString(raw, "dedupeKey");
  if (dedupeKey !== undefined) parsed.dedupeKey = dedupeKey;
  const opId = optionalString(raw, "opId");
  if (opId !== undefined) parsed.opId = opId;
  if (raw.signedBody !== undefined) parsed.signedBody = raw.signedBody;
  const included = inclusion(raw.inclusion);
  if (included) parsed.inclusion = included;
  if (raw.reply !== undefined) parsed.reply = raw.reply;
  const reason = optionalString(raw, "reason");
  if (reason !== undefined) parsed.reason = reason;
  const error = optionalString(raw, "error");
  if (error !== undefined) parsed.error = error;
  if (typeof raw.settledAt === "number") parsed.settledAt = raw.settledAt;
  return parsed;
}

export interface ReceiptStore {
  save(receipt: DeployReceipt): void;
  get(deployId: string): DeployReceipt | null;
  list(): DeployReceipt[];
  listPending(): PendingReceipt[];
  remove(deployId: string): void;
}

function keyFor(deployId: string): string {
  return `${RECEIPT_KEY_PREFIX}${deployId}`;
}

/** In-memory receipts for the Node live script and tests. */
export class MemoryReceiptStore implements ReceiptStore {
  private readonly receipts = new Map<string, DeployReceipt>();

  save(receipt: DeployReceipt): void {
    const valid = parseDeployReceipt(receipt);
    if (valid.state === "pending") this.capPending(valid.deployId);
    this.receipts.set(valid.deployId, valid);
  }

  get(deployId: string): DeployReceipt | null {
    const receipt = this.receipts.get(deployId);
    return receipt ? { ...receipt } : null;
  }

  list(): DeployReceipt[] {
    return [...this.receipts.values()].map((receipt) => ({ ...receipt }));
  }

  listPending(): PendingReceipt[] {
    return this.list()
      .filter((receipt) => receipt.state === "pending")
      .map((receipt) => ({ deployId: receipt.deployId, receipt }));
  }

  remove(deployId: string): void {
    this.receipts.delete(deployId);
  }

  private capPending(deployId: string): void {
    const pending = [...this.receipts.values()].filter(
      (receipt) => receipt.state === "pending",
    );
    if (pending.some((receipt) => receipt.deployId === deployId)) return;
    if (pending.length >= MAX_PENDING_RECEIPTS) {
      throw new ReceiptRefused(
        "too many signed writes are still waiting for finality; resolve one before signing another",
      );
    }
  }
}

/** Browser receipts are durable or they do not exist. A failed write fails closed. */
export class BrowserReceiptStore implements ReceiptStore {
  constructor(private readonly storage: Storage | null) {}

  save(receipt: DeployReceipt): void {
    const storage = this.required();
    if (receipt.state === "pending") this.capPending(receipt.deployId);
    const text = JSON.stringify(receipt);
    try {
      storage.setItem(keyFor(receipt.deployId), text);
      const stored = storage.getItem(keyFor(receipt.deployId));
      if (stored !== text) throw new ReceiptRefused("the browser did not keep the signed write");
      parseDeployReceipt(JSON.parse(stored));
    } catch (error) {
      if (error instanceof ReceiptRefused) throw error;
      throw new ReceiptRefused(
        "the browser could not keep a note of the signature, so nothing was sent",
      );
    }
  }

  get(deployId: string): DeployReceipt | null {
    const storage = this.required();
    let raw: string | null;
    try {
      raw = storage.getItem(keyFor(deployId));
    } catch {
      throw new ReceiptRefused("the browser could not read the saved write");
    }
    if (raw === null) return null;
    try {
      return parseDeployReceipt(JSON.parse(raw));
    } catch (error) {
      if (error instanceof ReceiptRefused) throw error;
      throw new ReceiptRefused("the saved write is not readable JSON");
    }
  }

  list(): DeployReceipt[] {
    const storage = this.required();
    const receipts: DeployReceipt[] = [];
    for (const deployId of this.keys(storage)) {
      try {
        const raw = storage.getItem(keyFor(deployId));
        if (raw !== null) receipts.push(parseDeployReceipt(JSON.parse(raw)));
      } catch {
        // listPending reports unreadable receipts; list() only returns valid ones.
      }
    }
    return receipts;
  }

  listPending(): PendingReceipt[] {
    const storage = this.required();
    const pending: PendingReceipt[] = [];
    for (const deployId of this.keys(storage)) {
      const raw = (() => {
        try {
          return storage.getItem(keyFor(deployId));
        } catch {
          return null;
        }
      })();
      if (raw === null) {
        pending.push({ deployId, error: "the saved write could not be read" });
        continue;
      }
      try {
        const receipt = parseDeployReceipt(JSON.parse(raw));
        if (receipt.state === "pending") pending.push({ deployId, receipt });
      } catch (error) {
        pending.push({
          deployId,
          error:
            error instanceof ReceiptRefused
              ? error.message
              : "the saved write is not readable JSON",
        });
      }
    }
    return pending;
  }

  remove(deployId: string): void {
    const storage = this.required();
    try {
      storage.removeItem(keyFor(deployId));
    } catch {
      throw new ReceiptRefused("the browser could not remove the saved write");
    }
  }

  private required(): Storage {
    if (!this.storage) {
      throw new ReceiptRefused(
        "the browser has no durable storage, so a signed write cannot be recovered",
      );
    }
    return this.storage;
  }

  private keys(storage: Storage): string[] {
    const ids: string[] = [];
    try {
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (key?.startsWith(RECEIPT_KEY_PREFIX)) {
          ids.push(key.slice(RECEIPT_KEY_PREFIX.length));
        }
      }
    } catch {
      throw new ReceiptRefused("the browser could not list saved writes");
    }
    return ids;
  }

  private capPending(deployId: string): void {
    let pending = 0;
    let already = false;
    for (const id of this.keys(this.required())) {
      try {
        const raw = this.required().getItem(keyFor(id));
        const receipt = raw === null ? null : parseDeployReceipt(JSON.parse(raw));
        if (receipt?.state !== "pending") continue;
        pending += 1;
        if (receipt.deployId === deployId) already = true;
      } catch {
        // An unreadable receipt still occupies a slot; keep counting it.
        pending += 1;
      }
    }
    if (already) return;
    if (pending >= MAX_PENDING_RECEIPTS) {
      throw new ReceiptRefused(
        "too many signed writes are still waiting for finality; resolve one before signing another",
      );
    }
  }
}
