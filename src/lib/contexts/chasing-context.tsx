import { createContext, useContext } from "react";

export interface ChasingContextValue {
  skippedIds: ReadonlySet<string>;
  setSkippedIds: (
    set: ReadonlySet<string> | ((prev: ReadonlySet<string>) => ReadonlySet<string>),
  ) => void;
  /** Called when a row's own Approve succeeds, so a pending bulk Retry won't send it again. */
  onApproved: (invoiceIds: readonly string[]) => void;
}

export const ChasingContext = createContext<ChasingContextValue | undefined>(undefined);

export function useChasingContext(): ChasingContextValue {
  const context = useContext(ChasingContext);
  if (!context) {
    throw new Error("useChasingContext must be used within ChasingLayout");
  }
  return context;
}
