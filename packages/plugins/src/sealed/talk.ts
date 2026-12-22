// What the host and a plugin's thread say to each other (D42). All of it is text and numbers, so
// nothing of the plugin's own making is ever run or looked into on the host's side.

export type Start = { shared: SharedArrayBuffer; entry: string; files: ReadonlyMap<string, Uint8Array> };
// wait: the host stands still for the answer, as mapping an event is done at once.
export type ToThread = { n: number; fn: string; args: (string | number | boolean)[]; wait: boolean; call?: number };
export type ToHost =
  | { say: "ready" }
  | { say: "broken"; error: string }
  | { say: "failed"; call?: number; error: string; spent: boolean }
  | { say: "done"; call: number; text: string }
  | { say: "fetch"; call: number; id: number; url: string; init: string }
  | { say: "sleep"; id: number; ms: number }
  | { say: "log"; line: string };
export type Answer = { n: number; text: string } | { n: number; error: string; spent: boolean };

// Places in the shared memory: the last answer waited for, the last message done with, and how
// many milliseconds the thread has worked.
export const ANSWERED = 0;
export const FINISHED = 1;
export const BUSY = 2;

// How long it may think at a stretch, and less when the host stands still for it.
export const THINK_MS = 1_000;
export const AT_ONCE_MS = 500;
export const MOST_TEXT = 10 * 1024 * 1024;
