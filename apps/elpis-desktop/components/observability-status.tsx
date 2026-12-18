import type { ReactNode } from "react";
import "./observability-status.css";

/** Keep the same reading position while an embedded report replaces the project picker. */
export function ObservabilityStatus({ children }: { children: ReactNode }) {
  return <div role="status" className="observability-status">{children}</div>;
}
