import type { RoutedEvent } from "./module.js";

// What a browser part does on the page: send one event, throw if the vendor refused it.
export type BrowserPart<S = any> = { send(event: RoutedEvent, settings: S): Promise<void> };

type Parts = Record<string, BrowserPart>;

// Parts are served before the SDK core, which finds them here (prd/decisions.md, D16).
export function register(name: string, part: BrowserPart): void {
  const g = globalThis as { __fw_parts?: Parts };
  (g.__fw_parts ??= {})[name] = part;
}

export function parts(): Parts {
  return (globalThis as { __fw_parts?: Parts }).__fw_parts ?? {};
}
