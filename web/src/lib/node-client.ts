/**
 * The node HTTP boundary.
 *
 * Everything here is framework-free so the same transport runs in the browser, in vitest
 * with a fake `fetch`, and in the Node live script. Reads are explore-deploys; writes are
 * signed deploys. Finality is a separate route and is enforced in `LiveApi`.
 */

export interface NodeStatus {
  networkId: string;
  shardId: string;
  latestBlockNumber: number;
  autopropose?: boolean;
  proposeOnDeploy?: boolean;
  manualPropose?: boolean;
  devMode?: boolean;
  acceptsDeploys?: boolean;
  degraded?: string;
  [key: string]: unknown;
}

export interface BlockRef {
  blockHash: string;
  blockNumber: number;
}

export interface ExploreResult {
  expr: unknown[];
  block: BlockRef;
  replySource: string;
}

export type DeployStatus =
  | { ProcessedWithSuccess: { deployResult: unknown[]; block: BlockRef } }
  | { ProcessedWithError: { deployError: string; block: BlockRef } }
  | { NotProcessed: { status: string } };

export class TransportError extends Error {
  readonly status?: number;
  readonly retryable: boolean;

  constructor(message: string, status?: number, retryable = false) {
    super(message);
    this.name = "TransportError";
    this.status = status;
    this.retryable = retryable;
  }
}

/**
 * The node refused admission. `definite` is true only for a recognized
 * admission error, where resubmitting a new deploy is safe. An opaque refusal
 * may still have been carried, so it must keep its receipt.
 */
export class DeployRejected extends Error {
  constructor(
    readonly body: string,
    readonly status: number,
    readonly definite = false,
  ) {
    super(`deploy rejected (${status}): ${body}`);
    this.name = "DeployRejected";
  }
}

export class DeployFailed extends Error {
  /** A deploy that ran in a finalized block was charged even though it failed. */
  readonly feeCharged = true;

  constructor(readonly deployError: string, readonly block: BlockRef) {
    super(`deploy ${block.blockHash} failed: ${deployError}`);
    this.name = "DeployFailed";
  }
}

/** A result cannot be trusted yet; keep the receipt and look again later. */
export class StillUnknown extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StillUnknown";
  }
}

const DEFINITE_ADMISSION = [
  /deploy signature is invalid/,
  /deploy shardid .* is not as expected network shard/,
  /phlo price .* is less than minimum price/,
  /deploy validafterblocknumber .* is too far in the future/,
];

/**
 * The pinned node's admission errors are definite. Anything else — an opaque
 * 400, a 409, a 5xx, a timeout, an unknown body — is ambiguous and keeps the
 * receipt, because the node may have carried the deploy.
 */
export function classifyAdmission(status: number, body: string): boolean {
  if (status !== 400) return false;
  const text = body.toLowerCase();
  return DEFINITE_ADMISSION.some((pattern) => pattern.test(text));
}

export class ProcessedTimeout extends Error {
  constructor(
    readonly deployId: string,
    readonly last = "not processed",
  ) {
    super(`deploy ${deployId} was not processed before the timeout (${last})`);
    this.name = "ProcessedTimeout";
  }
}

export class FinalityTimeout extends Error {
  constructor(readonly deployId: string, readonly blockHash: string) {
    super(`deploy ${deployId} processed in ${blockHash} but the block did not finalize`);
    this.name = "FinalityTimeout";
  }
}

export class DecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecodeError";
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface NodeTransport {
  status(): Promise<NodeStatus>;
  height(): Promise<number>;
  explore(term: string): Promise<ExploreResult>;
  submit(body: unknown): Promise<void>;
  deployStatus(deployId: string): Promise<DeployStatus>;
  isFinalized(blockHash: string): Promise<boolean>;
  /** The block-zero hash, or null when this node has no genesis route. */
  genesisBlockHash?(): Promise<string | null>;
  faucet(address: string): Promise<unknown>;
}

type FetchImpl = typeof fetch;

const MAX_READ_ATTEMPTS = 3;

/** The real node transport. `fetchImpl` is injectable for tests. */
export class HttpTransport implements NodeTransport {
  private readonly base: string;
  private genesisCache: string | null | undefined;

  constructor(
    baseUrl: string,
    // Call fetch through globalThis: a bare stored `fetch` loses the Window receiver
    // and browsers reject it with "Illegal invocation".
    private readonly fetchImpl: FetchImpl = (input, init) =>
      globalThis.fetch(input, init),
  ) {
    if (!baseUrl.trim()) {
      throw new ConfigError("node URL is empty");
    }
    this.base = baseUrl.replace(/\/+$/, "");
  }

  async status(): Promise<NodeStatus> {
    return this.getJson<NodeStatus>("/api/v1/status");
  }

  async height(): Promise<number> {
    const status = await this.status();
    if (typeof status.latestBlockNumber !== "number") {
      throw new DecodeError("status has no latestBlockNumber");
    }
    return status.latestBlockNumber;
  }

  async explore(term: string): Promise<ExploreResult> {
    return this.postJson<ExploreResult>(
      "/api/v1/explore-deploy",
      JSON.stringify(term),
      true,
    );
  }

  async submit(body: unknown): Promise<void> {
    const response = await this.request("/api/v1/deploy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text();
      const lower = text.toLowerCase();
      if (lower.includes("duplicate") || (lower.includes("already") && lower.includes("deploy"))) {
        return;
      }
      throw new DeployRejected(text, response.status, classifyAdmission(response.status, text));
    }
  }

  async deployStatus(deployId: string): Promise<DeployStatus> {
    return this.getJson<DeployStatus>(`/api/v1/deploy-status/${deployId}`);
  }

  async isFinalized(blockHash: string): Promise<boolean> {
    const value = await this.getText(`/api/is-finalized/${blockHash}`);
    try {
      return JSON.parse(value) === true;
    } catch {
      throw new DecodeError(`is-finalized returned ${value}`);
    }
  }

  /**
   * Read block zero. `/api/blocks/0/0` is preferred; `/api/blocks/0/1` is the
   * pinned node's tested range form. An absent route returns null so the caller
   * can record a status-only identity; a malformed 200 is an error.
   */
  async genesisBlockHash(): Promise<string | null> {
    if (this.genesisCache !== undefined) return this.genesisCache;
    for (const path of ["/api/blocks/0/0", "/api/blocks/0/1"]) {
      const response = await this.request(path, { method: "GET" });
      const text = await response.text();
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        continue;
      }
      if (!response.ok) {
        throw new TransportError(
          `${path}: ${response.status} ${text}`,
          response.status,
          response.status === 429 || response.status === 503,
        );
      }
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new DecodeError(`${path} did not return JSON`);
      }
      const rows = Array.isArray(body) ? body : [body];
      if (rows.length === 0) continue;
      const block = rows.find(
        (row) => row && typeof row === "object" && (row as { blockNumber?: unknown }).blockNumber === 0,
      ) ?? rows[0];
      const hash =
        block && typeof block === "object"
          ? (block as { blockHash?: unknown }).blockHash
          : undefined;
      if (typeof hash !== "string" || !hash) {
        throw new DecodeError(`${path} returned no block hash`);
      }
      this.genesisCache = hash;
      return hash;
    }
    this.genesisCache = null;
    return null;
  }

  async faucet(address: string): Promise<unknown> {
    return this.postJson<unknown>("/api/v1/faucet", JSON.stringify({ address }), false);
  }

  private async getJson<T>(path: string): Promise<T> {
    const text = await this.getText(path);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new DecodeError(`${path} did not return JSON`);
    }
  }

  private async getText(path: string): Promise<string> {
    let last: unknown;
    for (let attempt = 0; attempt < MAX_READ_ATTEMPTS; attempt += 1) {
      const response = await this.request(path, { method: "GET" });
      const text = await response.text();
      if (response.ok) return text;
      const error = new TransportError(
        `${path}: ${response.status} ${text}`,
        response.status,
        response.status === 429 || response.status === 503,
      );
      last = error;
      if (!error.retryable) throw error;
      await sleep(backoff(attempt, response.headers.get("retry-after")));
    }
    throw last instanceof Error ? last : new TransportError(`${path}: exhausted retries`);
  }

  private async postJson<T>(path: string, body: string, retry: boolean): Promise<T> {
    let last: unknown;
    const attempts = retry ? MAX_READ_ATTEMPTS : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const response = await this.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      const text = await response.text();
      if (response.ok) {
        try {
          return JSON.parse(text) as T;
        } catch {
          throw new DecodeError(`${path} did not return JSON`);
        }
      }
      const error = new TransportError(
        `${path}: ${response.status} ${text}`,
        response.status,
        response.status === 429 || response.status === 503,
      );
      last = error;
      if (!error.retryable) throw error;
      await sleep(backoff(attempt, response.headers.get("retry-after")));
    }
    throw last instanceof Error ? last : new TransportError(`${path}: exhausted retries`);
  }

  private request(path: string, init: RequestInit): Promise<Response> {
    return this.fetchImpl(`${this.base}${path}`, init).catch((error: unknown) => {
      throw new TransportError(
        `network error: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        true,
      );
    });
  }
}

function backoff(attempt: number, retryAfter: string | null): number {
  const header = retryAfter ? Number(retryAfter) * 1000 : 0;
  return Math.max(header, 250 * 2 ** attempt);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Poll a deploy until it is processed or the timeout expires. */
export async function waitProcessed(
  transport: NodeTransport,
  deployId: string,
  timeoutMs: number,
): Promise<DeployStatus> {
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  let last = "not processed";
  while (Date.now() < deadline) {
    try {
      const status = await transport.deployStatus(deployId);
      if (!("NotProcessed" in status)) return status;
      last = status.NotProcessed.status;
    } catch (error) {
      // A unavailable status read says nothing about the deploy. Keep polling
      // the same id; only the deadline may end the wait.
      last = `status unavailable: ${error instanceof Error ? error.message : String(error)}`;
    }
    await sleep(250 * 2 ** Math.min(attempt, 5));
    attempt += 1;
  }
  throw new ProcessedTimeout(deployId, last);
}

/** Poll finality until the block is final or the timeout expires. */
export async function waitFinalized(
  transport: NodeTransport,
  deployId: string,
  blockHash: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  while (Date.now() < deadline) {
    try {
      if (await transport.isFinalized(blockHash)) return;
    } catch {
      // A failed finality read is not a verdict. Keep checking the same block.
    }
    await sleep(250 * 2 ** Math.min(attempt, 5));
    attempt += 1;
  }
  throw new FinalityTimeout(deployId, blockHash);
}
