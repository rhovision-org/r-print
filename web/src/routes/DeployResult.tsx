import { useState } from "react";
import { useApi } from "../lib/api-context";
import { useDeployLog, useDeployRecords, usePendingReceipts } from "../lib/deploy-log-context";
import { useSettings } from "../lib/settings";
import { isPendingRecovery, type PendingCheckResult } from "../lib/types";

function short(value: string): string {
  return value.length > 18 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value;
}

function outcomeText(result: PendingCheckResult): string {
  const where = result.blockNumber !== undefined ? ` in block #${result.blockNumber}` : "";
  if (result.state === "finalized") return `Finalized${where}.`;
  if (result.state === "refused") {
    return `Finalized${where} with a refusal: ${result.reason ?? "refused"}.`;
  }
  if (result.state === "failed") {
    return `The deploy finalized${where} with an error; its fee was charged. ${result.error ?? ""}`.trim();
  }
  return "Still waiting for finality. Keep this receipt and check again later.";
}

export function DeployResult() {
  const log = useDeployLog();
  const api = useApi();
  const records = useDeployRecords(log);
  const pending = usePendingReceipts(log);
  const { settings } = useSettings();
  const [checking, setChecking] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, string>>({});
  const live = settings.mode === "live" && isPendingRecovery(api);

  async function check(deployId: string) {
    if (!isPendingRecovery(api)) return;
    setChecking(deployId);
    try {
      const result = await api.checkPending(deployId);
      setMessages((current) => ({ ...current, [deployId]: outcomeText(result) }));
    } catch (error) {
      setMessages((current) => ({
        ...current,
        [deployId]: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      setChecking(null);
    }
  }

  return (
    <div>
      <h1>Deploy result and history</h1>
      <p className="muted">
        Local history only. A deploy is shown as <strong>finalized</strong> only after the
        node reports processed-with-success and the containing block is final; the result is
        then read again from that same inclusion block.{" "}
        {settings.mode === "fixture"
          ? "Fixture mode does not submit deploys."
          : "Refusals are successful deploys carrying (false, reason)."}
      </p>

      <section className="panel">
        <h2>Pending writes</h2>
        <p className="muted">
          A signed write is kept with its deploy id and original chain until its inclusion
          finalizes. Checking it never signs or resubmits.
        </p>
        {pending.length === 0 ? (
          <p className="muted">No signed write is waiting for finality.</p>
        ) : (
          <table className="deploy-table">
            <thead>
              <tr>
                <th>Method</th>
                <th>Chain</th>
                <th>Deploy id</th>
                <th>Receipt</th>
                <th>Check</th>
              </tr>
            </thead>
            <tbody>
              {pending.map((entry) => {
                const receipt = entry.receipt;
                return (
                  <tr
                    key={entry.deployId}
                    data-testid="pending-receipt-row"
                    data-deploy-id={entry.deployId}
                  >
                    <td>
                      {receipt ? (
                        <>
                          <strong>{receipt.method}</strong>
                          <br />
                          <code>{receipt.target}</code>
                        </>
                      ) : (
                        <strong>Unreadable saved write</strong>
                      )}
                    </td>
                    <td>
                      {receipt ? (
                        <>
                          {receipt.chain.networkId} · {receipt.chain.shardId}
                          <br />
                          <code data-testid="receipt-genesis">
                            {receipt.chain.genesisBlockHash
                              ? short(receipt.chain.genesisBlockHash)
                              : "no genesis (status identity)"}
                          </code>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      <code>{entry.deployId}</code>
                    </td>
                    <td>
                      <span className="tag pending" data-testid="receipt-state">
                        {receipt?.state ?? "unreadable"}
                      </span>
                      {receipt?.inclusion ? (
                        <p className="muted">
                          included in <code>{short(receipt.inclusion.blockHash)}</code>
                        </p>
                      ) : null}
                    </td>
                    <td>
                      {entry.error ? (
                        <p className="error">
                          This receipt cannot be read. Do not resubmit it; check the original
                          network.
                        </p>
                      ) : (
                        <button
                          type="button"
                          className="secondary"
                          data-testid="pending-check"
                          disabled={!live || checking === entry.deployId}
                          onClick={() => check(entry.deployId)}
                        >
                          {checking === entry.deployId ? "Checking…" : "Check status"}
                        </button>
                      )}
                      <p className="muted" data-testid="pending-result">
                        {messages[entry.deployId] ?? ""}
                      </p>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {pending.length > 0 && settings.mode !== "live" ? (
          <p className="muted">Live mode is required to check a node.</p>
        ) : null}
      </section>

      <section className="panel">
        <h2>History</h2>
        {records.length === 0 ? (
          <p className="muted">No deploy attempts in this browser.</p>
        ) : (
          <table className="deploy-table">
            <thead>
              <tr>
                <th>Method</th>
                <th>Status</th>
                <th>Deploy id</th>
                <th>Block</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {records.map((record) => (
                <tr
                  key={record.id}
                  data-testid="deploy-row"
                  data-method={record.method}
                  data-status={record.status}
                  data-deploy-id={record.deployId ?? ""}
                  data-block-number={record.blockNumber ?? ""}
                >
                  <td>
                    <strong>{record.method}</strong>
                    <br />
                    <code>{record.target}</code>
                  </td>
                  <td>
                    <span
                      className={`tag ${record.status}`}
                      data-testid="deploy-status"
                    >
                      {record.status}
                    </span>
                  </td>
                  <td>
                    <code>{record.deployId ?? "—"}</code>
                  </td>
                  <td>
                    {record.blockNumber !== undefined
                      ? `#${record.blockNumber}`
                      : "—"}
                  </td>
                  <td>
                    {record.reason ? <p>reason: {record.reason}</p> : null}
                    {record.error ? <p className="error">{record.error}</p> : null}
                    {record.reply !== undefined ? (
                      <pre className="reply">{JSON.stringify(record.reply, null, 2)}</pre>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <button type="button" className="secondary" onClick={() => log.clear()}>
          Clear history
        </button>
      </section>

      <section className="panel">
        <h2>Reply shapes</h2>
        <dl>
          <dt>Success</dt>
          <dd>
            <code>(true, value)</code>
          </dd>
          <dt>Refusal</dt>
          <dd>
            <code>(false, "reason")</code> — returned as a refusal, not an error.
          </dd>
          <dt>Not processed / not final</dt>
          <dd>
            A timeout is never shown as success. The receipt keeps the deploy id and chain so
            the same deploy can be checked again.
          </dd>
        </dl>
      </section>
    </div>
  );
}
