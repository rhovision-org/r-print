/**
 * The live `RprintApi`.
 *
 * Reads are explore-deploys whose term replies on its first private name. Writes are signed
 * deploys; a write is a success only after the deploy is processed with success, its block
 * is final, and the reply is `(true, …)`. A `(false, reason)` reply is returned as a
 * refusal, not thrown. The key stays inside the WASM bridge.
 */

import type { RprintApi } from "./api";
import type { DeployLog, DeployRecord } from "./deploy-log";
import {
  RECEIPT_VERSION,
  ReceiptRefused,
  type DeployChainIdentity,
  type DeployReceipt,
} from "./deploy-receipt";
import { LiveExtras, type PayloadResult } from "./live-extras";
import { bytesValue } from "./op";
import {
  ConfigError,
  DecodeError,
  DeployFailed,
  DeployRejected,
  ProcessedTimeout,
  StillUnknown,
  waitFinalized,
  waitProcessed,
  type DeployStatus,
  type NodeTransport,
  type NodeStatus,
} from "./node-client";
import type { DecodedReply, SignOptions, WasmBridge } from "./wasm-bridge";
import type {
  AccountFunding,
  AdminInput,
  ArbitrationAuthority,
  ArbitrateInput,
  ArticleState,
  Attestation,
  AttestInput,
  CancelProposalInput,
  Charter,
  Correction,
  CorrectionInput,
  CoordinationState,
  CreateArticleInput,
  CreateCoordinationInput,
  CreateEditionInput,
  CreatePublicationInput,
  EditionEntry,
  EditionState,
  EscrowState,
  KeystoreInput,
  KeystoreResult,
  KnowledgeInput,
  LiveConfig,
  Member,
  MemberInput,
  Milestone,
  MilestoneActionInput,
  NetworkStatus,
  PendingCheckResult,
  PendingRecovery,
  ProposeCommissionInput,
  ProposalState,
  PublicationState,
  RecordCoordinationInput,
  Reply,
  ResolveDisputeInput,
  ResolveResult,
  SealEditionInput,
} from "./types";

export class WalletLockedError extends Error {
  constructor(method: string) {
    super(`${method} requires an unlocked wallet`);
    this.name = "WalletLockedError";
  }
}

type ReadResult = { ok: true; values: unknown[] } | { ok: false; reason: string };

export interface LiveApiOptions {
  bridge: WasmBridge;
  transport: NodeTransport;
  config: LiveConfig;
  log: DeployLog;
}

export class LiveApi implements RprintApi, AccountFunding, PendingRecovery {
  private readonly components = new Map<string, string>();
  private readonly bridge: WasmBridge;
  private readonly transport: NodeTransport;
  private readonly config: LiveConfig;
  private readonly log: DeployLog;

  constructor(options: LiveApiOptions) {
    this.bridge = options.bridge;
    this.transport = options.transport;
    this.config = options.config;
    this.log = options.log;
  }

  // ---------------------------------------------------------------- reads

  async resolveComponent(key: string): Promise<Reply<ResolveResult>> {
    const configured = this.config.componentUris?.[key];
    if (configured) {
      return { ok: true, value: { component: key, uri: configured, version: 1 } };
    }
    if (!this.config.rootUri) {
      return { ok: false, reason: "root not configured" };
    }
    const reply = await this.readAll(this.config.rootUri, "resolve", [key, 1]);
    if (!reply.ok) return reply;
    const uri = str(reply.values[0]);
    if (!uri) return { ok: false, reason: "unavailable" };
    const version = num(reply.values[1], 1);
    this.components.set(key, uri);
    return { ok: true, value: { component: key, uri, version } };
  }

  async networkStatus(): Promise<Reply<NetworkStatus>> {
    const status = await this.transport.status();
    return { ok: true, value: networkStatus(status, this.config.nodeUrl) };
  }

  async publicationInfo(uri: string): Promise<Reply<PublicationState>> {
    const reply = await this.readReply(uri, "info");
    if (!reply.ok) return reply;
    return { ok: true, value: publicationInfo(reply.value) };
  }

  async publicationCharter(uri: string): Promise<Reply<Charter>> {
    const reply = await this.readReply(uri, "charter");
    if (!reply.ok) return reply;
    return { ok: true, value: charter(reply.value) };
  }

  async publicationMembers(uri: string): Promise<Reply<Record<string, Member>>> {
    const reply = await this.readReply(uri, "members");
    if (!reply.ok) return reply;
    return { ok: true, value: members(reply.value) };
  }

  async publicationArbitration(uri: string): Promise<Reply<ArbitrationAuthority>> {
    const reply = await this.readAll(uri, "arbitration");
    if (!reply.ok) return reply;
    const kind = str(reply.values[0], "publication");
    return {
      ok: true,
      value: {
        kind: kind === "platform" ? "platform" : "publication",
        keys: strings(reply.values[1]),
        threshold: num(reply.values[2]),
      },
    };
  }

  async commissionProposalInfo(uri: string): Promise<Reply<ProposalState>> {
    const reply = await this.readReply(uri, "info");
    if (!reply.ok) return reply;
    return { ok: true, value: proposal(reply.value) };
  }

  async escrowInfo(uri: string): Promise<Reply<EscrowState>> {
    const reply = await this.readReply(uri, "info");
    if (!reply.ok) return reply;
    return { ok: true, value: escrow(reply.value) };
  }

  async articleInfo(uri: string): Promise<Reply<ArticleState>> {
    const reply = await this.readReply(uri, "info");
    if (!reply.ok) return reply;
    return { ok: true, value: article(reply.value) };
  }

  async editionInfo(uri: string): Promise<Reply<EditionState>> {
    const reply = await this.readReply(uri, "info");
    if (!reply.ok) return reply;
    return { ok: true, value: edition(reply.value) };
  }

  async coordinationInfo(uri: string): Promise<Reply<CoordinationState>> {
    const reply = await this.readReply(uri, "info");
    if (!reply.ok) return reply;
    return { ok: true, value: coordination(reply.value) };
  }

  async createCoordination(
    input: CreateCoordinationInput,
  ): Promise<Reply<{ uri: string }>> {
    const factory = await this.component("component:coordination-factory");
    return this.write(
      "createCoordination",
      {
        op: "createCoordination",
        factoryUri: factory,
        opId: input.opId,
        coordinationId: input.coordinationId,
        data: {
          publicationId: input.publicationId,
          publicationUri: input.publicationUri,
          subjectRef: {
            kind: input.subjectKind,
            id: input.subjectId,
            uri: input.subjectUri,
          },
          roomIdHash: input.roomIdHash,
          signerIds: input.signerIds,
        },
      },
      factory,
      (values) => ({ uri: str(values[0]) }),
    );
  }

  async recordCoordination(
    uri: string,
    input: RecordCoordinationInput,
  ): Promise<Reply<null>> {
    return this.write("recordCoordination", {
      op: "recordCoordination",
      recordUri: uri,
      opId: input.opId,
      coordinationId: input.coordinationId,
      pollIdHash: input.pollIdHash,
      outcomeHash: input.outcomeHash,
      signatures: input.signatures.map((signer) => ({
        memberId: signer.memberId,
        pubKey: { $bytes: signer.pubKey },
        sig: { $bytes: signer.sig },
      })),
    }, uri);
  }

  /** Live-only: fetch the deployed Codec's canonical admin payload. */
  payloadFor(
    domain: string,
    nonce: number,
    action: string,
    args: unknown,
  ): Promise<Reply<PayloadResult>> {
    return this.extras().payloadFor(domain, nonce, action, args);
  }

  adminPayloadFor(
    publicationId: string,
    nonce: number,
    action: string,
    args: unknown,
  ): Promise<Reply<PayloadResult>> {
    return this.extras().adminPayloadFor(publicationId, nonce, action, args);
  }

  arbitratePayloadFor(
    escrowId: string,
    nonce: number,
    writerBps: number,
  ): Promise<Reply<PayloadResult>> {
    return this.extras().arbitratePayloadFor(escrowId, nonce, writerBps);
  }

  /**
   * Live-only: top up the unlocked key's r-cash account from the native REV vault.
   *
   * This is not an `RprintApi` method. The deploy is value-moving and has no contract op id;
   * an ambiguous submit must be rechecked by deploy id, never re-signed.
   */
  async fundNativeAccount(amount: number): Promise<Reply<{ ownerId: string }>> {
    const factory = this.config.rcashAccountFactoryUri ?? "";
    if (!factory) {
      throw new ConfigError(
        "r-cash account factory is not configured; import deployments/devnet.json or set it in Network settings",
      );
    }
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new ConfigError("deposit amount must be a positive integer");
    }
    return this.write(
      "fundNativeAccount",
      {
        op: "rcashDeposit",
        accountFactoryUri: factory,
        amount,
        opId: `deposit:${Date.now().toString(36)}`,
      },
      factory,
      (values) => ({ ownerId: str(values[0]) }),
    );
  }

  // --------------------------------------------------------------- writes

  async createPublication(input: CreatePublicationInput): Promise<Reply<{ uri: string }>> {
    const factory = await this.component("component:publication-factory");
    return this.write(
      "createPublication",
      {
        op: "createPublication",
        factoryUri: factory,
        opId: input.opId,
        publicationId: input.publicationId,
        charter: chainCharter(input.charter),
        members: input.members,
      },
      factory,
      (values) => ({ uri: str(values[0]) }),
    );
  }

  async addMember(uri: string, input: MemberInput): Promise<Reply<null>> {
    return this.write("addMember", {
      op: "addMember",
      publicationUri: uri,
      opId: input.opId,
      memberId: input.memberId,
      role: input.role ?? "",
      did: input.did ?? "",
      attestationHash: input.attestationHash ?? "",
    }, uri);
  }

  async removeMember(uri: string, input: MemberInput): Promise<Reply<null>> {
    return this.write("removeMember", {
      op: "removeMember",
      publicationUri: uri,
      opId: input.opId,
      memberId: input.memberId,
    }, uri);
  }

  async setRole(uri: string, input: MemberInput): Promise<Reply<null>> {
    return this.write("setRole", {
      op: "setRole",
      publicationUri: uri,
      opId: input.opId,
      memberId: input.memberId,
      role: input.role ?? "",
    }, uri);
  }

  async attestSelf(uri: string, input: MemberInput): Promise<Reply<null>> {
    return this.write("attestSelf", {
      op: "attestSelf",
      publicationUri: uri,
      opId: input.opId,
      did: input.did ?? "",
      attestationHash: input.attestationHash ?? "",
    }, uri);
  }

  async pausePublication(
    uri: string,
    input: { opId: string; paused: boolean },
  ): Promise<Reply<null>> {
    return this.write("pausePublication", {
      op: "pausePublication",
      publicationUri: uri,
      opId: input.opId,
      paused: input.paused,
    }, uri);
  }

  async publicationAdmin(uri: string, input: AdminInput): Promise<Reply<null>> {
    return this.write("publicationAdmin", {
      op: "publicationAdmin",
      publicationUri: uri,
      nonce: input.nonce,
      action: input.action,
      args: input.args,
      sigs: input.sigs,
    }, uri);
  }

  async attachCover(
    uri: string,
    input: { opId: string; coverUri: string },
  ): Promise<Reply<null>> {
    return this.write("attachCover", {
      op: "attachCover",
      proposalUri: uri,
      opId: input.opId,
      coverUri: input.coverUri,
    }, uri);
  }

  async attachEscrowCover(
    uri: string,
    input: { opId: string; coverUri: string },
  ): Promise<Reply<null>> {
    return this.write("attachEscrowCover", {
      op: "attachEscrowCover",
      proposalUri: uri,
      opId: input.opId,
      coverUri: input.coverUri,
    }, uri);
  }

  async proposeCommission(
    input: ProposeCommissionInput,
  ): Promise<Reply<{ uri: string }>> {
    const factory = await this.component("component:commission-factory");
    return this.write(
      "proposeCommission",
      {
        op: "proposeCommission",
        factoryUri: factory,
        opId: input.opId,
        proposalId: input.proposalId,
        data: {
          publicationId: input.publicationId,
          publicationUri: input.publicationUri,
          writerDid: input.writerDid,
          titleHash: input.titleHash,
          briefHash: input.briefHash,
          total: input.total,
          milestones: input.milestones,
          graceBlocks: input.graceBlocks,
          disputeWindowBlocks: input.disputeWindowBlocks,
          requireFactCheck: input.requireFactCheck,
          fundingSource: "funder",
        },
      },
      factory,
      (values) => ({ uri: str(values[0]) }),
    );
  }

  async acceptProposal(uri: string, input: { opId: string }): Promise<Reply<null>> {
    return this.write("acceptProposal", {
      op: "acceptProposal",
      proposalUri: uri,
      opId: input.opId,
    }, uri);
  }

  async fundProposal(
    uri: string,
    input: { opId: string },
  ): Promise<Reply<{ escrowUri: string }>> {
    return this.write(
      "fundProposal",
      { op: "fundProposal", proposalUri: uri, opId: input.opId },
      uri,
      (values) => ({ escrowUri: str(values[0]) }),
    );
  }

  async cancelProposal(uri: string, input: CancelProposalInput): Promise<Reply<null>> {
    return this.write("cancelProposal", {
      op: "cancelProposal",
      proposalUri: uri,
      opId: input.opId,
      reasonHash: input.reasonHash,
    }, uri);
  }

  async submitMilestone(
    escrowUri: string,
    input: MilestoneActionInput,
  ): Promise<Reply<null>> {
    return this.write("submitMilestone", {
      op: "submitMilestone",
      escrowUri,
      opId: input.opId,
      milestoneId: input.milestoneId,
      evidenceHash: input.evidenceHash ?? "",
    }, escrowUri);
  }

  async releaseMilestone(
    escrowUri: string,
    input: MilestoneActionInput,
  ): Promise<Reply<null>> {
    return this.write("releaseMilestone", {
      op: "releaseMilestone",
      escrowUri,
      opId: input.opId,
      milestoneId: input.milestoneId,
    }, escrowUri);
  }

  async cancelEscrow(
    escrowUri: string,
    input: { opId: string; reasonHash: string },
  ): Promise<Reply<null>> {
    return this.write("cancelEscrow", {
      op: "cancelEscrow",
      escrowUri,
      opId: input.opId,
      reasonHash: input.reasonHash,
    }, escrowUri);
  }

  async disputeEscrow(
    escrowUri: string,
    input: { opId: string; reasonHash: string },
  ): Promise<Reply<null>> {
    return this.write("disputeEscrow", {
      op: "disputeEscrow",
      escrowUri,
      opId: input.opId,
      reasonHash: input.reasonHash,
    }, escrowUri);
  }

  async arbitrateEscrow(
    escrowUri: string,
    input: ArbitrateInput,
  ): Promise<Reply<null>> {
    return this.write("arbitrateEscrow", {
      op: "arbitrateEscrow",
      escrowUri,
      nonce: input.nonce,
      writerBps: input.writerBps,
      sigs: input.sigs,
      opId: input.opId,
    }, escrowUri);
  }

  async expireEscrow(
    escrowUri: string,
    input: { opId: string },
  ): Promise<Reply<null>> {
    return this.write("expireEscrow", {
      op: "expireEscrow",
      escrowUri,
      opId: input.opId,
    }, escrowUri);
  }

  async resolveDispute(
    escrowUri: string,
    input: ResolveDisputeInput,
  ): Promise<Reply<null>> {
    return this.write("resolveDispute", {
      op: "resolveDispute",
      escrowUri,
      opId: input.opId,
    }, escrowUri);
  }

  async createArticle(input: CreateArticleInput): Promise<Reply<{ uri: string }>> {
    const factory = await this.component("component:article-factory");
    const { opId, articleId, ...data } = input;
    return this.write(
      "createArticle",
      { op: "createArticle", factoryUri: factory, opId, articleId, data },
      factory,
      (values) => ({ uri: str(values[0]) }),
    );
  }

  async submitArticle(
    uri: string,
    input: { opId: string; contentHash: string },
  ): Promise<Reply<null>> {
    return this.write("submitArticle", {
      op: "submitArticle",
      articleUri: uri,
      opId: input.opId,
      contentHash: input.contentHash,
    }, uri);
  }

  async attachKnowledge(uri: string, input: KnowledgeInput): Promise<Reply<null>> {
    return this.write("attachKnowledge", {
      op: "attachKnowledge",
      articleUri: uri,
      opId: input.opId,
      kassetUri: input.kassetUri,
      claimUri: input.claimUri,
      provenanceUri: input.provenanceUri,
      credentialUri: input.credentialUri,
    }, uri);
  }

  async attestArticle(uri: string, input: AttestInput): Promise<Reply<null>> {
    return this.write("attestArticle", {
      op: "attestArticle",
      articleUri: uri,
      opId: input.opId,
      attestationId: input.attestationId,
      kind: input.kind,
      evidenceHash: input.evidenceHash,
    }, uri);
  }

  async approveArticle(uri: string, input: { opId: string }): Promise<Reply<null>> {
    return this.write("approveArticle", {
      op: "approveArticle",
      articleUri: uri,
      opId: input.opId,
    }, uri);
  }

  async publishArticle(uri: string, input: { opId: string }): Promise<Reply<null>> {
    return this.write("publishArticle", {
      op: "publishArticle",
      articleUri: uri,
      opId: input.opId,
    }, uri);
  }

  async correctArticle(uri: string, input: CorrectionInput): Promise<Reply<null>> {
    return this.write("correctArticle", {
      op: "correctArticle",
      articleUri: uri,
      opId: input.opId,
      correctionId: input.correctionId,
      kind: input.kind,
      bodyHash: input.bodyHash,
      reasonHash: input.reasonHash,
    }, uri);
  }

  async retractArticle(
    uri: string,
    input: { opId: string; reasonHash: string },
  ): Promise<Reply<null>> {
    return this.write("retractArticle", {
      op: "retractArticle",
      articleUri: uri,
      opId: input.opId,
      reasonHash: input.reasonHash,
    }, uri);
  }

  async createEdition(input: CreateEditionInput): Promise<Reply<{ uri: string }>> {
    const factory = await this.component("component:edition-factory");
    return this.write(
      "createEdition",
      {
        op: "createEdition",
        factoryUri: factory,
        opId: input.opId,
        editionId: input.editionId,
        data: {
          publicationId: input.publicationId,
          publicationUri: input.publicationUri,
          number: input.number,
          titleHash: input.titleHash,
          coverHash: input.coverHash,
        },
      },
      factory,
      (values) => ({ uri: str(values[0]) }),
    );
  }

  async appendEditionArticle(
    uri: string,
    input: { opId: string; articleUri: string },
  ): Promise<Reply<null>> {
    return this.write("appendEditionArticle", {
      op: "appendEditionArticle",
      editionUri: uri,
      opId: input.opId,
      articleUri: input.articleUri,
    }, uri);
  }

  async sealEdition(uri: string, input: SealEditionInput): Promise<Reply<null>> {
    return this.write("sealEdition", {
      op: "sealEdition",
      editionUri: uri,
      opId: input.opId,
      editorSig: input.editorSig,
    }, uri);
  }

  async keystoreCreate(input: KeystoreInput): Promise<Reply<KeystoreResult>> {
    const info = this.bridge.createWallet(input.password);
    return {
      ok: true,
      value: { address: info.address, document: info.document ?? "" },
    };
  }

  async keystoreUnlock(
    input: KeystoreInput & { document: string },
  ): Promise<Reply<KeystoreResult>> {
    const info = this.bridge.unlockWallet(input.document, input.password);
    return { ok: true, value: { address: info.address, document: input.document } };
  }

  // ------------------------------------------------------------- internals

  private extras(): LiveExtras {
    return new LiveExtras(this.bridge, this.transport, (key) =>
      this.resolveComponent(key),
    );
  }

  private async component(key: string): Promise<string> {
    const cached = this.components.get(key);
    if (cached) return cached;
    const reply = await this.resolveComponent(key);
    if (!reply.ok) {
      throw new ConfigError(
        `cannot resolve ${key} (${reply.reason}); check the root URI in Network settings`,
      );
    }
    return reply.value.uri;
  }

  private async readReply(uri: string, binding: string): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> {
    const reply = await this.readAll(uri, binding);
    if (!reply.ok) return reply;
    return { ok: true, value: reply.values[0] ?? null };
  }

  private async readAll(
    uri: string,
    binding: string,
    args?: unknown[],
  ): Promise<ReadResult> {
    const term = this.bridge.buildTerm({
      op: "read",
      uri,
      binding,
      args: args && args.length ? args : null,
    });
    const result = await this.transport.explore(term);
    if (!result.expr.length) {
      throw new DecodeError(
        `no reply from ${binding}; replySource=${result.replySource || "none"}`,
      );
    }
    const decoded = this.bridge.decodeReply(result.expr[0]);
    if (!decoded.ok) return { ok: false, reason: decoded.reason ?? "refused" };
    return { ok: true, values: decoded.values ?? [] };
  }

  /** One look at a saved write. It never signs or submits. */
  async checkPending(deployId: string): Promise<PendingCheckResult> {
    const receipt = this.log.receiptFor(deployId);
    if (!receipt) {
      throw new ReceiptRefused("No saved write with that deploy id exists in this browser.");
    }
    await this.assertSameChain(receipt.chain);
    const status = await waitProcessed(
      this.transport,
      deployId,
      this.config.ambiguousTimeoutMs ?? 120_000,
    ).catch((error) => {
      if (error instanceof ProcessedTimeout) {
        throw new StillUnknown(
          "The node has not reported this deploy yet. Keep the receipt and check again later.",
        );
      }
      throw error;
    });
    try {
      await this.awaitSettlement(receipt, status);
    } catch (error) {
      if (!(error instanceof DeployFailed)) throw error;
      const failed = this.log.receiptFor(deployId) ?? receipt;
      return {
        deployId,
        state: "failed",
        blockHash: failed.inclusion?.blockHash,
        blockNumber: failed.inclusion?.blockNumber,
        error: error.message,
      };
    }
    const settled = this.log.receiptFor(deployId) ?? receipt;
    return {
      deployId,
      state: settled.state === "rejected" ? "failed" : settled.state,
      blockHash: settled.inclusion?.blockHash,
      blockNumber: settled.inclusion?.blockNumber,
      reply: settled.reply,
      reason: settled.reason,
      error: settled.error,
    };
  }

  private async write<T>(
    method: string,
    request: unknown,
    target: string,
    map?: (values: unknown[]) => T,
  ): Promise<Reply<T>> {
    if (!this.bridge.isUnlocked()) throw new WalletLockedError(method);
    const requestRecord = asRecord(request);
    const opId = typeof requestRecord.opId === "string" ? requestRecord.opId : undefined;
    const dedupeKey = this.dedupeKey(method, target, requestRecord);
    this.assertNoPending(dedupeKey);
    const logId = this.log.begin({ method, target, opId });
    let receipt: DeployReceipt | undefined;
    let submitted = false;
    try {
      // One status read supplies the tip and the chain identity. Genesis is
      // read before signing; a node without the route falls back to network and
      // shard, which the pinned release runner later refuses.
      const status = await this.transport.status();
      const tip = status.latestBlockNumber;
      if (typeof tip !== "number") throw new DecodeError("status has no latestBlockNumber");
      const chain = await this.chainIdentityFromStatus(status);
      const term = this.bridge.buildTerm(request);
      const options: SignOptions = {
        validAfter: tip,
        phloLimit: this.config.phloLimit,
        phloPrice: this.config.phloPrice,
        shard: this.config.shardId,
      };
      const signed = this.bridge.signDeploy(term, options);
      receipt = {
        schema: RECEIPT_VERSION,
        recordId: logId,
        deployId: signed.deployId,
        signature: signed.deployId,
        signedBody: signed.body,
        method,
        target,
        dedupeKey,
        opId,
        signedAt: Date.now(),
        chain,
        state: "pending",
      };
      // The receipt must be durable before anything leaves the browser.
      this.log.saveReceipt(receipt);
      this.log.update(logId, {
        deployId: signed.deployId,
        receiptState: "pending",
        chain,
      });
      submitted = true;
      try {
        await this.transport.submit(signed.body);
      } catch (error) {
        if (error instanceof DeployRejected && error.definite) {
          this.settleReceipt(receipt, "rejected", { error: error.message }, {
            status: "failed",
            error: error.message,
          });
          throw error;
        }
        // An ambiguous refusal may still have been carried. Watch the same id.
        this.log.update(logId, { error: describe(error) });
        const watched = await waitProcessed(
          this.transport,
          signed.deployId,
          this.config.ambiguousTimeoutMs ?? 120_000,
        );
        return (await this.awaitSettlement(receipt, watched, map)) as Reply<T>;
      }
      const processed = await waitProcessed(
        this.transport,
        signed.deployId,
        this.config.processedTimeoutMs,
      );
      return (await this.awaitSettlement(receipt, processed, map)) as Reply<T>;
    } catch (error) {
      this.failWrite(logId, receipt, error, submitted);
      throw error;
    }
  }

  private dedupeKey(
    method: string,
    target: string,
    request: Record<string, unknown>,
  ): string {
    for (const field of [
      "publicationId",
      "articleId",
      "editionId",
      "coordinationId",
      "proposalId",
      "memberId",
      "milestoneId",
    ]) {
      const value = request[field];
      if (typeof value === "string" && value) return `${method}:${target}#${field}=${value}`;
    }
    return `${method}:${target}`;
  }

  /** Refuse to start the same action again while an earlier one may still land. */
  private assertNoPending(dedupeKey: string): void {
    for (const entry of this.log.listPendingReceipts()) {
      const saved = entry.receipt;
      if (!saved) continue;
      const key = saved.dedupeKey ?? `${saved.method}:${saved.target}`;
      if (key === dedupeKey) {
        throw new StillUnknown(
          `A ${saved.method} for this target is still waiting for finality. Check its saved deploy id in Deploy result instead of sending another.`,
        );
      }
    }
  }

  private async chainIdentityFromStatus(status: NodeStatus): Promise<DeployChainIdentity> {
    const networkId = str(status.networkId);
    const shardId = str(status.shardId);
    if (!networkId || !shardId) {
      throw new DecodeError("the node did not report its network and shard");
    }
    const genesis = this.transport.genesisBlockHash
      ? await this.transport.genesisBlockHash()
      : null;
    return {
      nodeUrl: this.config.nodeUrl,
      networkId,
      shardId,
      genesisBlockHash: genesis,
      identitySource: genesis ? "genesis" : "status",
    };
  }

  private async assertSameChain(expected: DeployChainIdentity): Promise<void> {
    const status = await this.transport.status();
    const current = await this.chainIdentityFromStatus(status);
    const trim = (url: string) => url.replace(/\/+$/, "");
    if (trim(current.nodeUrl) !== trim(expected.nodeUrl)) {
      throw new StillUnknown("This saved write belongs to a different node.");
    }
    if (current.networkId !== expected.networkId || current.shardId !== expected.shardId) {
      throw new StillUnknown("The node now reports a different network or shard.");
    }
    if (expected.genesisBlockHash) {
      if (!current.genesisBlockHash) {
        throw new StillUnknown(
          "This node cannot verify the deploy's original chain. Keep the receipt and check the original network.",
        );
      }
      if (current.genesisBlockHash.toLowerCase() !== expected.genesisBlockHash.toLowerCase()) {
        throw new StillUnknown("The node now reports a different genesis block.");
      }
    }
  }

  private async awaitSettlement(
    receipt: DeployReceipt,
    status: DeployStatus,
    map?: (values: unknown[]) => unknown,
  ): Promise<Reply<unknown>> {
    const deployId = receipt.deployId;
    if ("NotProcessed" in status) {
      throw new ProcessedTimeout(deployId, status.NotProcessed.status);
    }
    if (!("ProcessedWithError" in status) && !("ProcessedWithSuccess" in status)) {
      throw new StillUnknown(
        "The node returned an unrecognized deploy status. Keep the receipt and check again.",
      );
    }
    if ("ProcessedWithError" in status) {
      const block = status.ProcessedWithError.block;
      const inclusion = {
        blockHash: block.blockHash,
        blockNumber: block.blockNumber,
        variant: "error" as const,
      };
      this.markIncluded(receipt, inclusion);
      await waitFinalized(
        this.transport,
        deployId,
        block.blockHash,
        this.config.finalityTimeoutMs,
      );
      const fresh = await this.statusAfterFinality(deployId, "error", block.blockHash);
      await this.assertSameChain(receipt.chain);
      const failure = new DeployFailed(
        status.ProcessedWithError.deployError,
        fresh.ProcessedWithError.block,
      );
      this.settleReceipt(
        receipt,
        "failed",
        { inclusion, error: failure.message },
        {
          status: "failed",
          blockHash: block.blockHash,
          blockNumber: block.blockNumber,
          inclusion,
          error: failure.message,
          feeCharged: true,
        },
      );
      throw failure;
    }
    const success = status.ProcessedWithSuccess;
    const inclusion = {
      blockHash: success.block.blockHash,
      blockNumber: success.block.blockNumber,
      variant: "success" as const,
    };
    this.markIncluded(receipt, inclusion);
    await waitFinalized(
      this.transport,
      deployId,
      success.block.blockHash,
      this.config.finalityTimeoutMs,
    );
    // Read the result from the exact inclusion block that finalized. The first
    // status read is provisional and must not answer for another block.
    const fresh = await this.statusAfterFinality(
      deployId,
      "success",
      success.block.blockHash,
    );
    await this.assertSameChain(receipt.chain);
    const finalized = fresh.ProcessedWithSuccess;
    const decoded: DecodedReply = finalized.deployResult.length
      ? this.bridge.decodeReply(finalized.deployResult[0])
      : { ok: true, values: [] };
    if (!decoded.ok) {
      const reason = decoded.reason ?? "refused";
      this.settleReceipt(receipt, "refused", { inclusion, reason }, {
        status: "refused",
        blockHash: inclusion.blockHash,
        blockNumber: inclusion.blockNumber,
        inclusion,
        reason,
      });
      return { ok: false, reason };
    }
    const values = decoded.values ?? [];
    const value = map ? map(values) : null;
    this.settleReceipt(receipt, "finalized", { inclusion, reply: values }, {
      status: "finalized",
      blockHash: inclusion.blockHash,
      blockNumber: inclusion.blockNumber,
      inclusion,
      reply: values,
    });
    return { ok: true, value };
  }

  private async statusAfterFinality(
    deployId: string,
    variant: "success",
    blockHash: string,
  ): Promise<Extract<DeployStatus, { ProcessedWithSuccess: unknown }>>;
  private async statusAfterFinality(
    deployId: string,
    variant: "error",
    blockHash: string,
  ): Promise<Extract<DeployStatus, { ProcessedWithError: unknown }>>;
  private async statusAfterFinality(
    deployId: string,
    variant: "success" | "error",
    blockHash: string,
  ): Promise<DeployStatus> {
    const fresh = await this.transport.deployStatus(deployId);
    if (variant === "success") {
      if (!("ProcessedWithSuccess" in fresh)) {
        throw new StillUnknown(
          "The node no longer reports the finalized inclusion block for this deploy. Keep the receipt and check again.",
        );
      }
      if (fresh.ProcessedWithSuccess.block.blockHash !== blockHash) {
        throw new StillUnknown(
          "The node reported a different inclusion block than the one that finalized. Keep the receipt and check again.",
        );
      }
      return fresh;
    }
    if (!("ProcessedWithError" in fresh)) {
      throw new StillUnknown(
        "The node no longer reports the finalized inclusion block for this deploy. Keep the receipt and check again.",
      );
    }
    if (fresh.ProcessedWithError.block.blockHash !== blockHash) {
      throw new StillUnknown(
        "The node reported a different inclusion block than the one that finalized. Keep the receipt and check again.",
      );
    }
    return fresh;
  }

  private markIncluded(
    receipt: DeployReceipt,
    inclusion: DeployReceipt["inclusion"],
  ): void {
    const updated = { ...receipt, inclusion };
    try {
      this.log.saveReceipt(updated);
    } catch {
      // The pending receipt is already durable; an inclusion note is not worth
      // turning a landed deploy into a failure.
    }
    if (receipt.recordId) {
      this.log.update(receipt.recordId, {
        receiptState: "pending",
        blockHash: inclusion?.blockHash,
        blockNumber: inclusion?.blockNumber,
        inclusion,
      });
    }
  }

  private settleReceipt(
    receipt: DeployReceipt,
    state: DeployReceipt["state"],
    receiptPatch: Partial<DeployReceipt>,
    recordPatch: Partial<DeployRecord>,
  ): void {
    const settled: DeployReceipt = {
      ...receipt,
      ...receiptPatch,
      state,
      settledAt: Date.now(),
    };
    try {
      this.log.settleReceipt(settled);
    } catch {
      // The chain result is final. A storage failure must not turn it into an
      // ambiguous submit; the old pending receipt lets a reload re-check.
    }
    if (receipt.recordId) {
      this.log.update(receipt.recordId, { receiptState: state, ...recordPatch });
    }
  }

  private failWrite(
    logId: string,
    receipt: DeployReceipt | undefined,
    error: unknown,
    submitted: boolean,
  ): void {
    const message = describe(error);
    if (error instanceof DeployFailed) {
      this.log.update(logId, {
        status: "failed",
        error: message,
        receiptState: "failed",
        feeCharged: true,
      });
      return;
    }
    if (error instanceof DeployRejected && error.definite) {
      this.log.update(logId, {
        status: "failed",
        error: message,
        receiptState: "rejected",
      });
      return;
    }
    if (!submitted) {
      if (receipt) {
        try {
          this.log.removeReceipt(receipt.deployId);
        } catch {
          // The receipt was never durable or cannot be removed; the record
          // still says nothing was sent.
        }
      }
      this.log.update(logId, { status: "failed", error: message });
      return;
    }
    this.log.update(logId, {
      status: "pending",
      error: message,
      receiptState: "pending",
    });
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ------------------------------------------------------------- mappers

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.map(asRecord)
    : [];
}

/** The chain stores admin/arbitrator keys as byte arrays, not hex strings. */
function chainCharter(value: Charter): unknown {
  return {
    ...value,
    admins: value.admins.map(bytesValue),
    governance: {
      ...value.governance,
      arbitrators: (value.governance.arbitrators ?? []).map(bytesValue),
    },
  };
}

function networkStatus(status: NodeStatus, node: string): NetworkStatus {
  return {
    node,
    networkId: str(status.networkId),
    shardId: str(status.shardId),
    latestBlockNumber: num(status.latestBlockNumber),
    acceptsDeploys: bool(
      status.acceptsDeploys,
      bool(status.autopropose) || bool(status.proposeOnDeploy) || bool(status.manualPropose),
    ),
    degraded: str(status.degraded),
  };
}

function charter(raw: unknown): Charter {
  const value = asRecord(raw);
  const governance = asRecord(value.governance);
  return {
    nameHash: str(value.nameHash),
    mastheadHash: str(value.mastheadHash),
    taglineHash: str(value.taglineHash),
    foundedAtHeight: num(value.foundedAtHeight),
    treasuryAccountId: str(value.treasuryAccountId),
    assetId: "REV",
    revenueSplit: records(value.revenueSplit).map((split) => ({
      memberId: str(split.memberId),
      bps: num(split.bps),
    })),
    admins: strings(value.admins),
    threshold: num(value.threshold),
    governance: {
      maxMembers: num(governance.maxMembers, 32),
      requireFactCheck: bool(governance.requireFactCheck),
      requireKAsset: bool(governance.requireKAsset),
      disputeWindowBlocks: num(governance.disputeWindowBlocks),
      commissionGraceBlocks: num(governance.commissionGraceBlocks),
      arbitrators: strings(governance.arbitrators),
      arbitrationThreshold: num(governance.arbitrationThreshold),
    },
  };
}

function members(raw: unknown): Record<string, Member> {
  const value = asRecord(raw);
  const out: Record<string, Member> = {};
  for (const [key, item] of Object.entries(value)) {
    const member = asRecord(item);
    out[key] = {
      role: str(member.role, "contributor") as Member["role"],
      did: str(member.did),
      attestationHash: str(member.attestationHash),
      status: str(member.status, "active") === "removed" ? "removed" : "active",
      sinceHeight: num(member.sinceHeight),
    };
  }
  return out;
}

function publicationInfo(raw: unknown): PublicationState {
  const value = asRecord(raw);
  const coverUri = str(value.coverUri);
  const coverStatus = str(value.coverStatus);
  return {
    publicationId: str(value.publicationId),
    charterHash: str(value.charterHash),
    status: str(value.status, "active") as PublicationState["status"],
    admins: strings(value.admins),
    threshold: num(value.threshold),
    nonce: num(value.nonce),
    charter: charter(value.charter),
    members: members(value.members),
    ...(coverUri ? { coverUri } : {}),
    ...(coverStatus ? { coverStatus } : {}),
  };
}

function milestones(raw: unknown, defaultStatus: Milestone["status"]): Milestone[] {
  return records(raw).map((item) => {
    const evidence = str(item.evidenceHash);
    const submitted = num(item.submittedAtHeight);
    const released = num(item.releasedAtHeight);
    return {
      id: str(item.id),
      kind: str(item.kind, "stipend") as Milestone["kind"],
      amount: num(item.amount),
      deadlineHeight: num(item.deadlineHeight),
      status: str(item.status, defaultStatus) as Milestone["status"],
      ...(evidence ? { evidenceHash: evidence } : {}),
      ...(submitted ? { submittedAtHeight: submitted } : {}),
      ...(released ? { releasedAtHeight: released } : {}),
    };
  });
}

function proposal(raw: unknown): ProposalState {
  const value = asRecord(raw);
  const coverUri = str(value.coverUri);
  const coverStatus = str(value.coverStatus);
  const coverTier = str(value.coverTier);
  return {
    proposalId: str(value.proposalId),
    publicationId: str(value.publicationId),
    publicationUri: str(value.publicationUri),
    writerId: str(value.writerId),
    writerDid: str(value.writerDid),
    editorId: str(value.editorId),
    titleHash: str(value.titleHash),
    briefHash: str(value.briefHash),
    total: num(value.total),
    milestones: milestones(value.milestones, "pending"),
    graceBlocks: num(value.graceBlocks),
    disputeWindowBlocks: num(value.disputeWindowBlocks),
    requireFactCheck: bool(value.requireFactCheck),
    status: str(value.status, "proposed") as ProposalState["status"],
    escrowUri: str(value.escrowUri),
    createdAtHeight: num(value.createdAtHeight),
    ...(coverUri ? { coverUri } : {}),
    ...(coverStatus ? { coverStatus } : {}),
    ...(coverTier ? { coverTier: coverTier as ProposalState["coverTier"] } : {}),
    ...(coverTier === "escrow"
      ? {
          coverTarget: num(value.coverTarget),
          coverFunded: num(value.coverFunded),
          coverExpiryHeight: num(value.coverExpiryHeight),
        }
      : {}),
  };
}

function escrow(raw: unknown): EscrowState {
  const value = asRecord(raw);
  const dispute = asRecord(value.dispute);
  const coverUri = str(value.coverUri);
  const coverTier = str(value.coverTier);
  return {
    escrowId: str(value.escrowId),
    proposalId: str(value.proposalId),
    publicationId: str(value.publicationId),
    publicationUri: str(value.publicationUri),
    writerId: str(value.writerId),
    writerDid: str(value.writerDid),
    editorId: str(value.editorId),
    funderId: str(value.funderId),
    assetId: "REV",
    purseUri: str(value.purseUri),
    total: num(value.total),
    milestones: milestones(value.milestones, "pending"),
    graceBlocks: num(value.graceBlocks),
    disputeWindowBlocks: num(value.disputeWindowBlocks),
    hardDeadlineHeight: num(value.hardDeadlineHeight),
    paidWriter: num(value.paidWriter),
    refundedFunder: num(value.refundedFunder),
    fee: num(value.fee),
    status: str(value.status, "active") as EscrowState["status"],
    dispute: {
      by: str(dispute.by),
      reasonHash: str(dispute.reasonHash),
      atHeight: num(dispute.atHeight),
    },
    nonce: num(value.nonce),
    ...(coverUri ? { coverUri } : {}),
    ...(coverTier ? { coverTier: coverTier as EscrowState["coverTier"] } : {}),
    ...(coverTier === "escrow"
      ? {
          coverTarget: num(value.coverTarget),
          coverFunded: num(value.coverFunded),
          coverExpiryHeight: num(value.coverExpiryHeight),
        }
      : {}),
  };
}

function article(raw: unknown): ArticleState {
  const value = asRecord(raw);
  return {
    articleId: str(value.articleId),
    publicationId: str(value.publicationId),
    publicationUri: str(value.publicationUri),
    authors: records(value.authors).map((author) => ({
      memberId: str(author.memberId),
      did: str(author.did),
      bylineHash: str(author.bylineHash),
    })),
    contentHash: str(value.contentHash),
    license: str(value.license),
    customLicenseHash: str(value.customLicenseHash),
    access: str(value.access, "open") as ArticleState["access"],
    sectionHash: str(value.sectionHash),
    requireFactCheck: bool(value.requireFactCheck),
    requireKAsset: bool(value.requireKAsset),
    kassetUri: str(value.kassetUri),
    claimUri: str(value.claimUri),
    provenanceUri: str(value.provenanceUri),
    credentialUri: str(value.credentialUri),
    knowledgeAtHeight: num(value.knowledgeAtHeight),
    status: str(value.status, "draft") as ArticleState["status"],
    publishHeight: num(value.publishHeight),
    retractHeight: num(value.retractHeight),
    attestations: records(value.attestations).map(
      (item): Attestation => ({
        id: str(item.id),
        kind: str(item.kind, "editor") as Attestation["kind"],
        by: str(item.by),
        evidenceHash: str(item.evidenceHash),
      }),
    ),
    corrections: records(value.corrections).map(
      (item): Correction => ({
        id: str(item.id),
        kind: str(item.kind, "correction") as Correction["kind"],
        bodyHash: str(item.bodyHash),
        reasonHash: str(item.reasonHash),
        articleHash: str(item.articleHash),
        by: str(item.by),
      }),
    ),
    createdAtHeight: num(value.createdAtHeight),
  };
}

function edition(raw: unknown): EditionState {
  const value = asRecord(raw);
  const seal = asRecord(value.seal);
  return {
    editionId: str(value.editionId),
    publicationId: str(value.publicationId),
    publicationUri: str(value.publicationUri),
    number: num(value.number),
    titleHash: str(value.titleHash),
    coverHash: str(value.coverHash),
    articles: records(value.articles).map((item): EditionEntry => {
      const kassetUri = str(item.kassetUri);
      return {
        articleId: str(item.articleId),
        articleUri: str(item.articleUri),
        contentHash: str(item.contentHash),
        ...(kassetUri ? { kassetUri } : {}),
      };
    }),
    status: str(value.status, "draft") as EditionState["status"],
    seal: {
      manifestHash: str(seal.manifestHash),
      editorId: str(seal.editorId),
      editorSig: str(seal.editorSig),
      sealedAtHeight: num(seal.sealedAtHeight),
    },
    createdAtHeight: num(value.createdAtHeight),
  };
}

function coordination(raw: unknown): CoordinationState {
  const value = asRecord(raw);
  const subject = asRecord(value.subjectRef);
  return {
    coordinationId: str(value.coordinationId),
    publicationId: str(value.publicationId),
    publicationUri: str(value.publicationUri),
    subjectRef: {
      kind: str(subject.kind),
      id: str(subject.id),
      uri: str(subject.uri),
    },
    roomIdHash: str(value.roomIdHash),
    pollIdHash: str(value.pollIdHash),
    outcomeHash: str(value.outcomeHash),
    signers: strings(value.signers),
    signatures: records(value.signatures).map((item) => ({
      by: str(item.by),
      sig: str(item.sig),
      atHeight: num(item.atHeight),
    })),
    status: str(value.status, "open") as CoordinationState["status"],
    createdBy: str(value.createdBy),
    createdAtHeight: num(value.createdAtHeight),
    recordedAtHeight: num(value.recordedAtHeight),
  };
}
