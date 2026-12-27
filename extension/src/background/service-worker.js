import { GitHubClient } from "../lib/github.js";
import { ExtensionStorage } from "../lib/storage.js";
import { assertAuthorizedSender } from "./message-guard.js";
import { SyncEngine } from "./sync-engine.js";

const DEVICE_POLL_ALARM = "leetcommit-device-poll";
const LEETCODE_URL_PATTERNS = ["https://leetcode.com/*", "https://leetcode.cn/*"];
const LEETCODE_ORIGIN_RE = /^https:\/\/leetcode\.(?:com|cn)\//;

const storage = new ExtensionStorage(chrome.storage.local);
const github = new GitHubClient();

const engine = new SyncEngine({
  storage,
  github,
  onBadgeChange: async ({ text, color }) => {
    try {
      await chrome.action.setBadgeText({ text: text || "" });
      if (color) {
        await chrome.action.setBadgeBackgroundColor({ color });
      }
    } catch {
      // Ignore badge update errors in non-action contexts
    }
  },
  onNotifyTab: async (tabId, payload) => {
    try {
      await chrome.tabs.sendMessage(tabId, payload);
    } catch {
      // Tab may have been closed or navigated away
    }
  }
});

let devicePollTimer = null;

function stopDevicePollTimer() {
  if (devicePollTimer) {
    clearTimeout(devicePollTimer);
    devicePollTimer = null;
  }
  chrome.alarms.clear(DEVICE_POLL_ALARM).catch(() => {});
}

async function scheduleNextDevicePoll(intervalSeconds = 5) {
  stopDevicePollTimer();
  const delayMs = Math.max(5, Number(intervalSeconds) || 5) * 1000;
  devicePollTimer = setTimeout(async () => {
    const res = await engine.pollDeviceFlow();
    if (res.status === "pending") {
      await scheduleNextDevicePoll(res.interval || intervalSeconds);
    } else {
      stopDevicePollTimer();
    }
  }, delayMs);

  // Backup alarm in case service worker suspends while user finishes auth in browser
  chrome.alarms.create(DEVICE_POLL_ALARM, { periodInMinutes: 0.5 });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === DEVICE_POLL_ALARM) {
    const res = await engine.pollDeviceFlow();
    if (res.status !== "pending") {
      stopDevicePollTimer();
    }
  }
});

async function injectScriptsIntoTab(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["src/content/interceptor.js"],
    world: "MAIN"
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["src/content/bridge.js"],
    world: "ISOLATED"
  });
}

async function injectIntoExistingLeetCodeTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: LEETCODE_URL_PATTERNS });
    for (const tab of tabs) {
      if (tab.id) {
        injectScriptsIntoTab(tab.id).catch(() => {});
      }
    }
  } catch {
    // Ignore tab query errors during startup
  }
}

chrome.runtime.onInstalled.addListener(() => {
  engine.refreshBadge().catch(() => {});
  injectIntoExistingLeetCodeTabs().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  engine.refreshBadge().catch(() => {});
});

async function openConnectWindow() {
  const url = chrome.runtime.getURL("src/popup/popup.html?window=1");
  try {
    const existing = await chrome.tabs.query({
      url: chrome.runtime.getURL("src/popup/popup.html*")
    });
    for (const tab of existing) {
      if (tab.id) {
        await chrome.tabs.remove(tab.id).catch(() => {});
      }
    }
  } catch {
    // Ignore tab cleanup failures
  }

  await chrome.windows.create({
    url,
    type: "popup",
    width: 440,
    height: 700,
    focused: true
  });
}

async function fetchLeetCodeProfileStats(origin = "https://leetcode.com") {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const statusRes = await fetch(`${origin}/graphql`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        operationName: "globalData",
        query: "query globalData { userStatus { username isSignedIn } }"
      }),
      signal: controller.signal
    });
    if (!statusRes.ok) return null;
    const statusJson = await statusRes.json();
    const userStatus = statusJson?.data?.userStatus;
    if (!userStatus?.isSignedIn || !userStatus?.username) return null;

    const statsRes = await fetch(`${origin}/graphql`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        operationName: "userProfileStats",
        variables: { username: userStatus.username },
        query: `query userProfileStats($username: String!) {
          matchedUser(username: $username) {
            username
            submitStatsGlobal {
              acSubmissionNum {
                difficulty
                count
              }
            }
          }
        }`
      }),
      signal: controller.signal
    });
    if (!statsRes.ok) return null;
    const statsJson = await statsRes.json();
    const acList = statsJson?.data?.matchedUser?.submitStatsGlobal?.acSubmissionNum || [];
    const byDiff = Object.fromEntries(acList.map((item) => [item.difficulty, Number(item.count || 0)]));
    const parsed = {
      username: userStatus.username,
      total: byDiff.All ?? (byDiff.Easy || 0) + (byDiff.Medium || 0) + (byDiff.Hard || 0),
      easy: byDiff.Easy ?? 0,
      medium: byDiff.Medium ?? 0,
      hard: byDiff.Hard ?? 0
    };
    return engine.updateLeetCodeStats(parsed);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function findTargetLeetCodeTab() {
  const activeTabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const active = activeTabs[0];
  if (active?.id && active.url && LEETCODE_ORIGIN_RE.test(active.url)) {
    return active;
  }
  const leetcodeTabs = await chrome.tabs.query({ url: LEETCODE_URL_PATTERNS });
  return leetcodeTabs.find((t) => t.active) || leetcodeTabs[0] || null;
}

async function scanActiveLeetCodeTab() {
  const tab = await findTargetLeetCodeTab();
  if (!tab?.id) {
    throw new Error("No open LeetCode problem tab found. Open a problem on leetcode.com first.");
  }

  await injectScriptsIntoTab(tab.id);
  const scanRes = await chrome.tabs.sendMessage(tab.id, { type: "SCAN_LATEST_ACCEPTED" });
  if (!scanRes?.ok) {
    throw new Error(scanRes?.error || "Could not find an Accepted submission on this page.");
  }
  return scanRes;
}

async function handleMessage(message, sender) {
  assertAuthorizedSender(message?.type, sender, {
    extensionId: chrome.runtime.id,
    extensionOrigin: chrome.runtime.getURL("")
  });

  switch (message?.type) {
    case "GET_STATE": {
      const publicState = await engine.getPublicState();
      const stale =
        !publicState.leetcodeStats ||
        Date.now() - Number(publicState.leetcodeStats.updatedAt || 0) > 60_000;
      if (stale) {
        await fetchLeetCodeProfileStats();
      }
      return { ok: true, state: await engine.getPublicState() };
    }

    case "REFRESH_LEETCODE_STATS": {
      await fetchLeetCodeProfileStats(message.origin || "https://leetcode.com");
      return { ok: true, state: await engine.getPublicState() };
    }

    case "UPDATE_LEETCODE_STATS": {
      await engine.updateLeetCodeStats(message.stats);
      return { ok: true };
    }

    case "CONNECT_WITH_PAT": {
      const data = await engine.connectWithPat(message.token);
      return { ok: true, ...data, state: await engine.getPublicState() };
    }

    case "START_DEVICE_FLOW": {
      const flow = await engine.startDeviceFlow(message.clientId, message.scope);
      await scheduleNextDevicePoll(flow.interval || 5);
      if (message.openTab !== false && flow.verificationUri) {
        await chrome.tabs.create({ url: flow.verificationUri });
      }
      return { ok: true, flow, state: await engine.getPublicState() };
    }

    case "POLL_DEVICE_FLOW": {
      const result = await engine.pollDeviceFlow();
      if (result.status !== "pending") {
        stopDevicePollTimer();
      }
      return { ok: true, result, state: await engine.getPublicState() };
    }

    case "CANCEL_DEVICE_FLOW": {
      stopDevicePollTimer();
      await engine.cancelDeviceFlow();
      return { ok: true, state: await engine.getPublicState() };
    }

    case "LIST_REPOS": {
      const repos = await engine.listRepositories();
      return { ok: true, repos };
    }

    case "CREATE_REPO": {
      const repo = await engine.createRepository(message.payload || {});
      return { ok: true, repo, state: await engine.getPublicState() };
    }

    case "SELECT_REPO": {
      const repo = await engine.selectRepository(message.repo || {});
      return { ok: true, repo, state: await engine.getPublicState() };
    }

    case "UPDATE_PREFERENCES": {
      const preferences = await engine.updatePreferences(message.preferences || {});
      return { ok: true, preferences, state: await engine.getPublicState() };
    }

    case "DISCONNECT_GITHUB": {
      stopDevicePollTimer();
      await engine.disconnectGitHub();
      return { ok: true, state: await engine.getPublicState() };
    }

    case "TEST_CONNECTION": {
      const result = await engine.testConnection();
      return { ok: true, result };
    }

    case "SUBMISSION_ACCEPTED": {
      const tabId = sender?.tab?.id ?? null;
      return engine.handleSubmissionAccepted(message.submission, tabId, {
        allowResync: Boolean(message.allowResync)
      });
    }

    case "SCAN_ACTIVE_LEETCODE_TAB": {
      const scanResult = await scanActiveLeetCodeTab();
      return { ok: true, scanResult, state: await engine.getPublicState() };
    }

    case "APPROVE_PENDING_COMMIT": {
      return engine.approvePendingCommit({
        submissionId: message.submissionId || null,
        enableAutoCommit: Boolean(message.enableAutoCommit),
        notifyOriginTab: Boolean(message.notifyOriginTab)
      });
    }

    case "DISMISS_PENDING_COMMIT": {
      await engine.dismissPendingCommit(message.submissionId || null);
      return { ok: true, state: await engine.getPublicState() };
    }

    case "CLEAR_HISTORY": {
      await storage.clearHistory();
      return { ok: true, state: await engine.getPublicState() };
    }

    case "OPEN_CONNECT_WINDOW": {
      await openConnectWindow();
      return { ok: true };
    }

    default:
      return { ok: false, error: `Unknown message type: ${message?.type}` };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then((result) => sendResponse(result))
    .catch((err) => {
      sendResponse({
        ok: false,
        status: "ERROR",
        error: err?.message || "Unexpected service worker error"
      });
    });
  return true; // Keep message channel open for async response
});
