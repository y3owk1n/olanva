// A chat's incoming webhook, told apart by its address. Anything that isn't Discord gets Slack's
// form, which Mattermost and others read too.
export type ChatService = "slack" | "discord";
export function chatOf(url: string): ChatService {
  return /^https:\/\/(\w+\.)?discord(app)?\.com\/api\/webhooks\//.test(url) ? "discord" : "slack";
}
export const CHAT: Record<ChatService, string> = { slack: "Slack", discord: "Discord" };

// Posts it, and says how that went in words an admin can act on.
export async function postChat(
  url: string,
  body: Record<ChatService, object>,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const to = chatOf(url);
  try {
    const res = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body[to]),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return "sent";
    return res.status === 404 || res.status === 403 || res.status === 410
      ? `${CHAT[to]} no longer accepts this webhook. Make a new one there`
      : `${CHAT[to]} answered ${res.status}`;
  } catch (err) {
    return `could not post to ${CHAT[to]}: ${err instanceof Error ? err.message : String(err)}`;
  }
}
