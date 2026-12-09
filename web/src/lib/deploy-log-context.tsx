import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { DeployLog, DeployRecord } from "./deploy-log";
import type { PendingReceipt } from "./deploy-receipt";

const DeployLogContext = createContext<DeployLog | null>(null);

export function DeployLogProvider({
  log,
  children,
}: {
  log: DeployLog;
  children: ReactNode;
}) {
  return <DeployLogContext.Provider value={log}>{children}</DeployLogContext.Provider>;
}

export function useDeployLog(): DeployLog {
  const log = useContext(DeployLogContext);
  if (!log) throw new Error("useDeployLog must be used inside DeployLogProvider");
  return log;
}

/** Subscribe a component to the in-memory history. */
export function useDeployRecords(log: DeployLog): DeployRecord[] {
  const [records, setRecords] = useState<DeployRecord[]>(() => log.list());
  useEffect(() => {
    setRecords(log.list());
    return log.subscribe(() => setRecords(log.list()));
  }, [log]);
  return records;
}

function pendingSafely(log: DeployLog): PendingReceipt[] {
  try {
    return log.listPendingReceipts();
  } catch (error) {
    return [
      {
        deployId: "storage",
        error:
          error instanceof Error
            ? error.message
            : "the saved writes could not be read from this browser",
      },
    ];
  }
}

/** Subscribe a component to saved writes that have not settled. */
export function usePendingReceipts(log: DeployLog): PendingReceipt[] {
  const [pending, setPending] = useState<PendingReceipt[]>(() => pendingSafely(log));
  useEffect(() => {
    const refresh = () => setPending(pendingSafely(log));
    refresh();
    return log.subscribe(refresh);
  }, [log]);
  return pending;
}
