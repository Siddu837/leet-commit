export const CONTENT_SCRIPT_ALLOWED_TYPES = new Set([
  "SUBMISSION_ACCEPTED",
  "APPROVE_PENDING_COMMIT",
  "DISMISS_PENDING_COMMIT",
  "OPEN_CONNECT_WINDOW",
  "UPDATE_LEETCODE_STATS"
]);

const LEETCODE_ORIGIN_RE = /^https:\/\/leetcode\.(?:com|cn)(?:\/|$)/;

export function assertAuthorizedSender(
  messageType,
  sender,
  { extensionId = "", extensionOrigin = "" } = {}
) {
  if (!messageType || typeof messageType !== "string") {
    throw new Error("Invalid message type.");
  }

  if (extensionId && sender?.id && sender.id !== extensionId) {
    throw new Error("Unauthorized extension sender.");
  }

  const isFromContentTab = Boolean(sender?.tab);
  if (isFromContentTab) {
    const tabUrl = sender.tab?.url || sender.url || "";
    if (!LEETCODE_ORIGIN_RE.test(tabUrl)) {
      throw new Error("Unauthorized content script origin.");
    }
    if (!CONTENT_SCRIPT_ALLOWED_TYPES.has(messageType)) {
      throw new Error(`Privilege denied: ${messageType} cannot be called from a web tab.`);
    }
    return true;
  }

  if (extensionOrigin && sender?.url && !sender.url.startsWith(extensionOrigin)) {
    throw new Error("Unauthorized extension page origin.");
  }

  return true;
}
