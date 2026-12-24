// B314: the security log and every workspace's own, for a company's monitoring. The api tries an
// address with it before keeping it, and the worker sends with it.
export type LogEntry = {
  // Unique for good, so one sent twice can be told.
  id: string;
  at: string;
  who: string | null;
  action: string;
  about: string | null;
  address: string | null;
  // Null for what was done to the install itself.
  workspace: string | null;
  detail: unknown;
};

// Entries as one JSON array. Any 2xx takes them. Anything else says why, and is tried again.
export async function sendLog(
  doFetch: typeof fetch,
  to: { url: string; header: string | null; value: string | null },
  entries: LogEntry[],
): Promise<{ ok: true } | { ok: false; why: string }> {
  try {
    const res = await doFetch(to.url, {
      method: "POST",
      // Its key goes nowhere but to the address it was given for.
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "user-agent": "olanva",
        ...(to.header && to.value && { [to.header]: to.value }),
      },
      body: JSON.stringify(entries),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { ok: true };
    const said = (await res.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 200);
    return { ok: false, why: `it answered ${res.status}${said ? `: ${said}` : ""}` };
  } catch (err) {
    // B390: it says what to do about it.
    if ((err as Error).name === "PrivateAddress") return { ok: false, why: (err as Error).message };
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    return {
      ok: false,
      why:
        (err as Error).name === "TimeoutError"
          ? "it didn't answer within 15 seconds"
          : `it can't be reached${cause ? ` (${cause})` : ""}`,
    };
  }
}
