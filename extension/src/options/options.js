import { DEFAULT_PREFERENCES } from "../lib/constants.js";
import { formatCommitMessage } from "../lib/formatter.js";

const $ = (id) => document.getElementById(id);

const SAMPLE_SUBMISSION = {
  problemId: "1",
  title: "Two Sum",
  titleSlug: "two-sum",
  difficulty: "Easy",
  lang: "python3",
  langVerbose: "Python3",
  runtime: "42 ms",
  memory: "16.8 MB"
};

let currentState = null;

function toSafeHttpsUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ""));
    return parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

async function sendMessage(payload) {
  const res = await chrome.runtime.sendMessage(payload);
  if (res && res.ok === false) {
    throw new Error(res.error || "Request failed");
  }
  return res;
}

function showBanner(text, isError = false) {
  const el = $("status-banner");
  if (!text) {
    el.className = "banner hidden";
    el.textContent = "";
    return;
  }
  el.className = isError ? "banner error" : "banner";
  el.textContent = text;
}

function updateTemplatePreview() {
  const tpl = $("commit-template").value || DEFAULT_PREFERENCES.commitMessageTemplate;
  $("commit-preview").textContent = formatCommitMessage(SAMPLE_SUBMISSION, tpl);
}

function renderHistoryTable() {
  const history = currentState?.syncHistory || [];
  const search = $("history-search").value.trim().toLowerCase();
  const statusFilter = $("history-filter").value;

  const filtered = history.filter((item) => {
    if (statusFilter !== "ALL" && item.status !== statusFilter) return false;
    if (!search) return true;
    const hay = `${item.problemId || ""} ${item.title || ""} ${item.titleSlug || ""} ${item.lang || ""} ${item.solutionPath || ""}`.toLowerCase();
    return hay.includes(search);
  });

  $("history-count").textContent = `${filtered.length} of ${history.length} entries`;

  const tbody = $("history-tbody");
  tbody.innerHTML = "";
  $("table-empty").classList.toggle("hidden", filtered.length > 0);

  for (const item of filtered) {
    const tr = document.createElement("tr");

    const tdTitle = document.createElement("td");
    tdTitle.textContent = `${item.problemId ? `${item.problemId}. ` : ""}${item.title || item.titleSlug}`;

    const tdDiff = document.createElement("td");
    tdDiff.textContent = item.difficulty || "—";

    const tdLang = document.createElement("td");
    tdLang.textContent = item.lang || "—";

    const tdPath = document.createElement("td");
    const codeEl = document.createElement("code");
    codeEl.textContent = item.solutionPath || "—";
    tdPath.appendChild(codeEl);

    const tdStatus = document.createElement("td");
    const badge = document.createElement("span");
    badge.className = `badge badge-${item.status}`;
    badge.textContent = item.status;
    if (item.error) {
      badge.title = item.error;
    }
    tdStatus.appendChild(badge);

    const tdWhen = document.createElement("td");
    tdWhen.textContent = item.timestamp ? new Date(item.timestamp).toLocaleString() : "—";

    const tdLink = document.createElement("td");
    const safeUrl = toSafeHttpsUrl(item.commitUrl || item.fileUrl);
    if (safeUrl) {
      const a = document.createElement("a");
      a.className = "link";
      a.href = safeUrl;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = item.commitSha ? item.commitSha.slice(0, 7) : "Open";
      tdLink.appendChild(a);
    } else {
      tdLink.textContent = "—";
    }

    tr.append(tdTitle, tdDiff, tdLang, tdPath, tdStatus, tdWhen, tdLink);
    tbody.appendChild(tr);
  }
}

function renderState(state) {
  currentState = state;
  const chip = $("connection-chip");
  if (state.isConnected) {
    chip.className = "chip connected";
    chip.textContent = `Connected: @${state.user.login}`;
  } else {
    chip.className = "chip";
    chip.textContent = "Not Connected";
  }

  $("summary-user").textContent = state.isConnected ? `@${state.user.login}` : "Not connected";
  $("summary-repo").textContent = state.repo?.fullName
    ? `${state.repo.fullName} (${state.repo.branch})`
    : "Not selected";

  const modeLabels = {
    auto: "Auto-commit on Accepted",
    ask: "Ask before every commit",
    disabled: "Paused"
  };
  const synced = state.syncedStats || { total: 0, easy: 0, medium: 0, hard: 0 };
  const lc = state.leetcodeStats;
  const primary = lc || synced;
  const easy = Number(primary.easy ?? 0);
  const medium = Number(primary.medium ?? 0);
  const hard = Number(primary.hard ?? 0);
  const total = Number(primary.total ?? easy + medium + hard);
  const denom = Math.max(1, easy + medium + hard);

  $("opt-stat-total").textContent = String(total);
  $("opt-stat-easy").textContent = String(easy);
  $("opt-stat-medium").textContent = String(medium);
  $("opt-stat-hard").textContent = String(hard);

  $("opt-bar-easy").style.width = total > 0 ? `${(easy / denom) * 100}%` : "0%";
  $("opt-bar-medium").style.width = total > 0 ? `${(medium / denom) * 100}%` : "0%";
  $("opt-bar-hard").style.width = total > 0 ? `${(hard / denom) * 100}%` : "0%";

  $("opt-stats-subtitle").textContent = lc?.username
    ? `LeetCode @${lc.username} · Committed via LeetCommit: ${synced.total} (${synced.easy} Easy / ${synced.medium} Medium / ${synced.hard} Hard)`
    : `Committed via LeetCommit: ${synced.total} unique problems`;

  $("summary-mode").textContent = modeLabels[state.preferences.commitMode] || state.preferences.commitMode;
  if (state.preferences.folderStrategy === "custom") {
    const folder = state.preferences.customFolderTemplate || "(root)";
    const file = state.preferences.customFileTemplate || "{paddedId}-{slug}.{ext}";
    $("summary-folder").textContent = `custom: ${folder} / ${file}`;
  } else {
    $("summary-folder").textContent = state.preferences.folderStrategy;
  }

  $("commit-template").value =
    state.preferences.commitMessageTemplate || DEFAULT_PREFERENCES.commitMessageTemplate;
  updateTemplatePreview();
  renderHistoryTable();
}

async function init() {
  try {
    const res = await sendMessage({ type: "GET_STATE" });
    renderState(res.state);
  } catch (err) {
    showBanner(err.message, true);
  }

  $("commit-template").addEventListener("input", updateTemplatePreview);

  $("btn-save-template").addEventListener("click", async () => {
    try {
      const tpl =
        $("commit-template").value.trim() || DEFAULT_PREFERENCES.commitMessageTemplate;
      const res = await sendMessage({
        type: "UPDATE_PREFERENCES",
        preferences: { commitMessageTemplate: tpl }
      });
      renderState(res.state);
      showBanner("Commit message template saved.");
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  $("btn-reset-template").addEventListener("click", async () => {
    $("commit-template").value = DEFAULT_PREFERENCES.commitMessageTemplate;
    updateTemplatePreview();
    const res = await sendMessage({
      type: "UPDATE_PREFERENCES",
      preferences: { commitMessageTemplate: DEFAULT_PREFERENCES.commitMessageTemplate }
    });
    renderState(res.state);
    showBanner("Reset commit message template to default.");
  });

  $("history-search").addEventListener("input", renderHistoryTable);
  $("history-filter").addEventListener("change", renderHistoryTable);

  $("btn-clear-history").addEventListener("click", async () => {
    const res = await sendMessage({ type: "CLEAR_HISTORY" });
    renderState(res.state);
    showBanner("Sync history cleared.");
  });
}

init();
