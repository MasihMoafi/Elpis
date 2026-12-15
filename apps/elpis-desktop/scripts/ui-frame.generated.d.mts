import type { fixture } from "../tests/parity-fixture.cts";

type Page = Pick<Awaited<ReturnType<typeof fixture>>["page"], "url" | "locator" | "evaluate" | "viewportSize">;

/** Typed interface to the shared browser checker, which is synchronized byte for byte. */
export function inspectFrame(page: Page, rule?: {
  ready?: string;
  scope?: string;
  forbidden?: string;
  required?: string[];
  inViewport?: string[];
  contained?: [string, string][];
  sameRows?: [string, string][];
  samePage?: [string, string][];
  singleLine?: boolean;
  reference?: string;
  singleLineItems?: string;
}): Promise<void>;
