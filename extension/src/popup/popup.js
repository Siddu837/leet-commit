import { DEFAULT_PREFERENCES, FOLDER_STRATEGIES } from "../lib/constants.js";
import { buildTargetPaths } from "../lib/formatter.js";

const $ = (id) => document.getElementById(id);

const SAMPLE_SUBMISSION = {
  problemId: "2262",
  title: "Total Appeal of A String",
  titleSlug: "total-appeal-of-a-string",
  difficulty: "Hard",
  lang: "cpp",
  langVerbose: "C++",
  topicTags: ["hash-table", "string"],
  timestamp: Math.floor(Date.now() / 1000)
};

if (new URLSearchParams(window.location.search).get("window") === "1") {
  document.body.classList.add("standalone-window");
}

let cachedState = null;
let cachedRepos = [];
let devicePollHandle = null;
let customPathSaveTimer = null;

function toSafeHttpsUrl(rawUrl, fallback = "#") {
  try {
    const parsed = new URL(String(rawUrl || ""));
    return parsed.protocol === "https:" ? parsed.href : fallback;
  } catch {
    return fallback;
  }
}

async function sendMessage(payload) {
  const res = await chrome.runtime.sendMessage(payload);
  if (res && res.ok === false) {
    throw new Error(res.error || "Request failed");
  }
  return res;
}

function showAlert(message, type = "error") {
  const banner = $("alert-banner");
  if (!message) {
    banner.className = "alert hidden";
    banner.textContent = "";
    return;
  }
  banner.className = `alert alert-${type}`;
  banner.textContent = message;
}

function formatRelativeTime(ts) {
  if (!ts) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ts).toLocaleDateString();
}

function renderPending(state) {
  const section = $("pending-section");
  const pending = state.pendingSubmission;
  if (!pending) {
    section.classList.add("hidden");
    return;
  }

  section.classList.remove("hidden");
  const prefix = pending.problemId ? `${pending.problemId}. ` : "";
  const stats = [pending.langVerbose || pending.lang, pending.runtime, pending.memory]
    .filter(Boolean)
    .join(" · ");
  $("pending-summary").textContent = `${prefix}${pending.title} (${stats})`;
  $("pending-path").textContent = pending.targetPaths?.solutionPath || pending.titleSlug;

  const ready = Boolean(state.isConnected && state.repo?.owner && state.repo?.name);
  $("pending-actions").classList.toggle("hidden", !ready);
  $("pending-connect-hint").classList.toggle("hidden", ready);
}

function renderRepoDropdown(repos, selectedRepo) {
  const select = $("repo-select");
  select.innerHTML = "";

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = repos.length
    ? "Select a repository..."
    : "No repositories loaded — create one or refresh";
  select.appendChild(placeholder);

  let foundSelected = false;
  for (const repo of repos) {
    const opt = document.createElement("option");
    opt.value = repo.fullName;
    opt.textContent = repo.private ? `${repo.fullName} (private)` : repo.fullName;
    opt.dataset.owner = repo.owner;
    opt.dataset.name = repo.name;
    opt.dataset.branch = repo.defaultBranch || "main";
    opt.dataset.private = repo.private ? "1" : "0";
    if (selectedRepo?.fullName === repo.fullName) {
      opt.selected = true;
      foundSelected = true;
    }
    select.appendChild(opt);
  }

  if (selectedRepo?.fullName && !foundSelected) {
    const opt = document.createElement("option");
    opt.value = selectedRepo.fullName;
    opt.textContent = selectedRepo.fullName;
    opt.dataset.owner = selectedRepo.owner;
    opt.dataset.name = selectedRepo.name;
    opt.dataset.branch = selectedRepo.branch || "main";
    opt.dataset.private = selectedRepo.private ? "1" : "0";
    opt.selected = true;
    select.appendChild(opt);
  }

  if (selectedRepo?.branch) {
    $("branch-input").value = selectedRepo.branch;
  }
}

function renderHistory(history = []) {
  const list = $("history-list");
  const empty = $("history-empty");
  list.innerHTML = "";

  const recent = history.slice(0, 5);
  empty.classList.toggle("hidden", recent.length > 0);

  for (const item of recent) {
    const li = document.createElement("li");
    const statusClass =
      item.status === "ERROR"
        ? "is-error"
        : item.status === "UNCHANGED"
          ? "is-unchanged"
          : "is-committed";
    li.className = `history-item ${statusClass}`;

    const meta = document.createElement("div");
    meta.className = "history-meta";

    const title = document.createElement("span");
    title.className = "history-title";
    title.textContent = `${item.problemId ? `${item.problemId}. ` : ""}${item.title || item.titleSlug}`;

    const sub = document.createElement("span");
    sub.className = "history-sub";
    const statusLabel =
      item.status === "COMMITTED"
        ? "Committed"
        : item.status === "UNCHANGED"
          ? "Unchanged"
          : "Failed";
    sub.textContent = `${statusLabel} · ${item.lang || ""} · ${formatRelativeTime(item.timestamp)}`;

    meta.append(title, sub);
    li.appendChild(meta);

    const safeUrl = toSafeHttpsUrl(item.commitUrl || item.fileUrl, "");
    if (safeUrl) {
      const link = document.createElement("a");
      link.className = "btn btn-ghost btn-sm";
      link.href = safeUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "View";
      li.appendChild(link);
    }

    list.appendChild(li);
  }
}

function renderDashboard(state) {
  const section = $("dashboard-section");
  const synced = state.syncedStats || { total: 0, easy: 0, medium: 0, hard: 0 };
  const lc = state.leetcodeStats;
  const shouldShow = Boolean(state.isConnected || lc || synced.total > 0 || state.pendingSubmission);
  section.classList.toggle("hidden", !shouldShow);
  if (!shouldShow) return;

  const primary = lc || synced;
  const easy = Number(primary.easy ?? 0);
  const medium = Number(primary.medium ?? 0);
  const hard = Number(primary.hard ?? 0);
  const total = Number(primary.total ?? easy + medium + hard);
  const denom = Math.max(1, easy + medium + hard);

  $("stat-total").textContent = String(total);
  $("stat-easy").textContent = String(easy);
  $("stat-medium").textContent = String(medium);
  $("stat-hard").textContent = String(hard);

  $("bar-easy").style.width = total > 0 ? `${(easy / denom) * 100}%` : "0%";
  $("bar-medium").style.width = total > 0 ? `${(medium / denom) * 100}%` : "0%";
  $("bar-hard").style.width = total > 0 ? `${(hard / denom) * 100}%` : "0%";

  $("dashboard-source").textContent = lc?.username
    ? `LeetCode @${lc.username}`
    : "Synced stats";

  $("dashboard-synced-summary").textContent = lc
    ? `Committed via LeetCommit: ${synced.total} total (${synced.easy} Easy · ${synced.medium} Medium · ${synced.hard} Hard)`
    : "Open leetcode.com signed in to also pull your full LeetCode profile counts.";
}

function getDraftCustomPreferences() {
  return {
    folderStrategy: $("folder-strategy").value,
    customFolderTemplate: $("custom-folder-input").value.trim(),
    customFileTemplate: $("custom-file-input").value.trim()
  };
}

function updateFolderPreview(preferences) {
  const draft = getDraftCustomPreferences();
  $("custom-path-box").classList.toggle(
    "hidden",
    draft.folderStrategy !== FOLDER_STRATEGIES.CUSTOM
  );

  const effectivePrefs = {
    ...preferences,
    ...draft
  };

  const paths = buildTargetPaths(SAMPLE_SUBMISSION, effectivePrefs);
  $("folder-preview").textContent = paths.solutionPath;

  if (cachedState?.pendingSubmission) {
    const pendingPaths = buildTargetPaths(cachedState.pendingSubmission, effectivePrefs);
    $("pending-path").textContent = pendingPaths.solutionPath;
  }
}

async function persistCustomPathPreferences({ showSavedBanner = false } = {}) {
  const draft = getDraftCustomPreferences();
  $("custom-save-hint").textContent = "Saving...";
  const res = await sendMessage({
    type: "UPDATE_PREFERENCES",
    preferences: {
      folderStrategy: draft.folderStrategy,
      customFolderTemplate: draft.customFolderTemplate,
      customFileTemplate: draft.customFileTemplate
    }
  });
  cachedState = res.state;
  $("custom-save-hint").textContent = "Saved";
  renderPending(res.state);
  if (showSavedBanner) {
    showAlert("Custom folder and file structure saved.", "success");
  }
  return res.state;
}

function renderState(state) {
  cachedState = state;
  renderPending(state);
  renderDashboard(state);

  const statusPill = $("status-pill");
  if (!state.isConnected) {
    statusPill.className = "status-badge pill-warn";
    statusPill.textContent = "Disconnected";
  } else if (!state.repo?.name) {
    statusPill.className = "status-badge pill-warn";
    statusPill.textContent = "Select Repo";
  } else if (state.preferences.commitMode === "disabled") {
    statusPill.className = "status-badge pill-neutral";
    statusPill.textContent = "Paused";
  } else {
    statusPill.className = "status-badge pill-success";
    statusPill.textContent =
      state.preferences.commitMode === "auto" ? "Auto-Commit" : "Ask Mode";
  }

  $("connect-section").classList.toggle("hidden", state.isConnected);
  $("connected-section").classList.toggle("hidden", !state.isConnected);

  if (!state.isConnected) {
    const waiting = Boolean(state.deviceFlow?.userCode);
    $("device-start-box").classList.toggle("hidden", waiting);
    $("device-waiting-box").classList.toggle("hidden", !waiting);
    if (waiting) {
      switchTab("device");
      $("device-user-code").textContent = state.deviceFlow.userCode;
      $("device-verify-link").href = toSafeHttpsUrl(
        state.deviceFlow.verificationUri,
        "https://github.com/login/device"
      );
      startDevicePolling(state.deviceFlow.interval || 5);
    } else {
      stopDevicePolling();
    }
    return;
  }

  stopDevicePolling();

  $("user-avatar").src = toSafeHttpsUrl(state.user.avatarUrl, "../../assets/icon48.png");
  $("user-name").textContent = state.user.name || state.user.login;
  $("user-link").textContent = `@${state.user.login}`;
  $("user-link").href = toSafeHttpsUrl(
    state.user.htmlUrl,
    `https://github.com/${encodeURIComponent(state.user.login)}`
  );
  $("auth-badge").textContent = state.authMethod === "device_oauth" ? "OAuth" : "PAT";

  renderRepoDropdown(cachedRepos, state.repo);

  $("repo-status-hint").textContent = state.repo?.fullName
    ? `Target: ${state.repo.fullName} (${state.repo.branch})`
    : "Choose or create a target repo";

  const modeRadios = document.querySelectorAll('input[name="commitMode"]');
  for (const radio of modeRadios) {
    radio.checked = radio.value === state.preferences.commitMode;
  }
  $("folder-strategy").value = state.preferences.folderStrategy;
  $("custom-folder-input").value = state.preferences.customFolderTemplate ?? "";
  $("custom-file-input").value = state.preferences.customFileTemplate ?? "";
  updateFolderPreview(state.preferences);
  $("include-readme").checked = Boolean(state.preferences.includeReadme);
  $("skip-unchanged").checked = Boolean(state.preferences.skipIfUnchanged);

  renderHistory(state.syncHistory);
}

function switchTab(which) {
  const isPat = which === "pat";
  $("tab-pat").classList.toggle("active", isPat);
  $("tab-device").classList.toggle("active", !isPat);
  $("tab-pat").setAttribute("aria-selected", String(isPat));
  $("tab-device").setAttribute("aria-selected", String(!isPat));
  $("panel-pat").classList.toggle("hidden", !isPat);
  $("panel-device").classList.toggle("hidden", isPat);
}

function stopDevicePolling() {
  if (devicePollHandle) {
    clearInterval(devicePollHandle);
    devicePollHandle = null;
  }
}

function startDevicePolling(intervalSeconds = 5) {
  stopDevicePolling();
  devicePollHandle = setInterval(async () => {
    try {
      const res = await sendMessage({ type: "POLL_DEVICE_FLOW" });
      if (res.result?.status === "complete") {
        stopDevicePolling();
        cachedRepos = res.result.repos || [];
        showAlert(`Connected as @${res.result.user.login}!`, "success");
        renderState(res.state);
      } else if (res.result?.status === "error") {
        stopDevicePolling();
        showAlert(res.result.error, "error");
        renderState(res.state);
      }
    } catch (err) {
      stopDevicePolling();
      showAlert(err.message, "error");
    }
  }, Math.max(5, intervalSeconds) * 1000);
}

async function loadInitialState() {
  try {
    const res = await sendMessage({ type: "GET_STATE" });
    if (res.state.isConnected) {
      try {
        const repoRes = await sendMessage({ type: "LIST_REPOS" });
        cachedRepos = repoRes.repos || [];
      } catch {
        cachedRepos = [];
      }
    }
    renderState(res.state);
  } catch (err) {
    showAlert(err.message, "error");
  }
}

function bindEvents() {
  $("tab-pat").addEventListener("click", () => switchTab("pat"));
  $("tab-device").addEventListener("click", () => switchTab("device"));

  $("btn-toggle-pat").addEventListener("click", () => {
    const input = $("pat-input");
    const isHidden = input.type === "password";
    input.type = isHidden ? "text" : "password";
    $("btn-toggle-pat").textContent = isHidden ? "Hide" : "Show";
  });

  $("btn-connect-pat").addEventListener("click", async () => {
    showAlert(null);
    const btn = $("btn-connect-pat");
    btn.disabled = true;
    btn.textContent = "Connecting...";
    try {
      const res = await sendMessage({
        type: "CONNECT_WITH_PAT",
        token: $("pat-input").value
      });
      $("pat-input").value = "";
      cachedRepos = res.repos || [];
      showAlert(`Connected as @${res.user.login}! Select a repository below.`, "success");
      renderState(res.state);
    } catch (err) {
      showAlert(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Connect GitHub Account";
    }
  });

  $("btn-start-device").addEventListener("click", async () => {
    showAlert(null);
    const btn = $("btn-start-device");
    btn.disabled = true;
    try {
      const scope = $("device-private-scope").checked ? "repo" : "public_repo";
      const res = await sendMessage({
        type: "START_DEVICE_FLOW",
        clientId: $("oauth-client-id").value,
        scope,
        openTab: true
      });
      renderState(res.state);
    } catch (err) {
      showAlert(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  $("btn-copy-code").addEventListener("click", async () => {
    const code = $("device-user-code").textContent;
    if (code && code !== "----") {
      await navigator.clipboard.writeText(code);
      $("btn-copy-code").textContent = "Copied!";
      setTimeout(() => {
        $("btn-copy-code").textContent = "Copy";
      }, 1500);
    }
  });

  $("btn-cancel-device").addEventListener("click", async () => {
    stopDevicePolling();
    const res = await sendMessage({ type: "CANCEL_DEVICE_FLOW" });
    renderState(res.state);
  });

  $("btn-disconnect").addEventListener("click", async () => {
    const res = await sendMessage({ type: "DISCONNECT_GITHUB" });
    cachedRepos = [];
    showAlert("Disconnected GitHub account.", "success");
    renderState(res.state);
  });

  $("btn-refresh-repos").addEventListener("click", async () => {
    showAlert(null);
    try {
      const res = await sendMessage({ type: "LIST_REPOS" });
      cachedRepos = res.repos || [];
      renderRepoDropdown(cachedRepos, cachedState?.repo);
      showAlert(`Loaded ${cachedRepos.length} repositories.`, "success");
    } catch (err) {
      showAlert(err.message, "error");
    }
  });

  $("btn-toggle-new-repo").addEventListener("click", () => {
    $("new-repo-form").classList.toggle("hidden");
  });

  $("btn-cancel-new-repo").addEventListener("click", () => {
    $("new-repo-form").classList.add("hidden");
  });

  $("btn-create-repo").addEventListener("click", async () => {
    showAlert(null);
    const btn = $("btn-create-repo");
    btn.disabled = true;
    try {
      const res = await sendMessage({
        type: "CREATE_REPO",
        payload: {
          name: $("new-repo-name").value,
          isPrivate: $("new-repo-private").checked
        }
      });
      cachedRepos = [res.repo, ...cachedRepos];
      $("new-repo-name").value = "";
      $("new-repo-form").classList.add("hidden");
      showAlert(`Created & selected ${res.repo.fullName}!`, "success");
      renderState(res.state);
    } catch (err) {
      showAlert(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  $("repo-select").addEventListener("change", () => {
    const opt = $("repo-select").selectedOptions[0];
    if (opt?.dataset.branch) {
      $("branch-input").value = opt.dataset.branch;
    }
  });

  $("btn-save-repo").addEventListener("click", async () => {
    showAlert(null);
    const opt = $("repo-select").selectedOptions[0];
    if (!opt || !opt.value) {
      showAlert("Please select a repository first.", "error");
      return;
    }
    try {
      const res = await sendMessage({
        type: "SELECT_REPO",
        repo: {
          owner: opt.dataset.owner,
          name: opt.dataset.name,
          fullName: opt.value,
          branch: $("branch-input").value.trim() || "main",
          private: opt.dataset.private === "1"
        }
      });
      showAlert(`Target set to ${res.repo.fullName} (${res.repo.branch}).`, "success");
      renderState(res.state);
    } catch (err) {
      showAlert(err.message, "error");
    }
  });

  document.querySelectorAll('input[name="commitMode"]').forEach((radio) => {
    radio.addEventListener("change", async (e) => {
      const res = await sendMessage({
        type: "UPDATE_PREFERENCES",
        preferences: { commitMode: e.target.value }
      });
      renderState(res.state);
    });
  });

  $("folder-strategy").addEventListener("change", async (e) => {
    const strategy = e.target.value;
    updateFolderPreview(cachedState?.preferences);
    const res = await sendMessage({
      type: "UPDATE_PREFERENCES",
      preferences: { folderStrategy: strategy }
    });
    renderState(res.state);
  });

  const onCustomInput = () => {
    updateFolderPreview(cachedState?.preferences);
    $("custom-save-hint").textContent = "Saving...";
    if (customPathSaveTimer) clearTimeout(customPathSaveTimer);
    customPathSaveTimer = setTimeout(() => {
      persistCustomPathPreferences().catch(() => {});
    }, 200);
  };

  $("custom-folder-input").addEventListener("input", onCustomInput);
  $("custom-file-input").addEventListener("input", onCustomInput);

  $("btn-save-custom-path").addEventListener("click", async () => {
    showAlert(null);
    if (customPathSaveTimer) {
      clearTimeout(customPathSaveTimer);
      customPathSaveTimer = null;
    }
    const nextState = await persistCustomPathPreferences({ showSavedBanner: true });
    renderState(nextState);
  });

  $("btn-refresh-stats").addEventListener("click", async () => {
    const btn = $("btn-refresh-stats");
    btn.disabled = true;
    btn.textContent = "...";
    try {
      const res = await sendMessage({ type: "REFRESH_LEETCODE_STATS" });
      renderState(res.state);
    } catch (err) {
      showAlert(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Refresh";
    }
  });

  $("include-readme").addEventListener("change", async (e) => {
    const res = await sendMessage({
      type: "UPDATE_PREFERENCES",
      preferences: { includeReadme: e.target.checked }
    });
    renderState(res.state);
  });

  $("skip-unchanged").addEventListener("change", async (e) => {
    const res = await sendMessage({
      type: "UPDATE_PREFERENCES",
      preferences: { skipIfUnchanged: e.target.checked }
    });
    renderState(res.state);
  });

  $("btn-commit-pending").addEventListener("click", async () => {
    await handleCommitPending(false);
  });

  $("btn-commit-auto").addEventListener("click", async () => {
    await handleCommitPending(true);
  });

  $("btn-dismiss-pending").addEventListener("click", async () => {
    const res = await sendMessage({ type: "DISMISS_PENDING_COMMIT" });
    renderState(res.state);
  });

  $("btn-test-connection").addEventListener("click", async () => {
    showAlert(null);
    try {
      const res = await sendMessage({ type: "TEST_CONNECTION" });
      if (!res.result.ok) {
        showAlert(res.result.error, "error");
      } else {
        const repoText = res.result.repoOk ? " & repository accessible" : "";
        showAlert(`GitHub token valid (@${res.result.user.login})${repoText}.`, "success");
      }
    } catch (err) {
      showAlert(err.message, "error");
    }
  });

  $("btn-scan-tab").addEventListener("click", async () => {
    showAlert(null);
    const btn = $("btn-scan-tab");
    btn.disabled = true;
    btn.textContent = "Checking...";
    try {
      const res = await sendMessage({ type: "SCAN_ACTIVE_LEETCODE_TAB" });
      const syncStatus = res.scanResult?.result?.status;
      if (syncStatus === "COMMITTED") {
        showAlert(
          `Committed ${res.scanResult.result.solutionPath} to ${res.scanResult.result.repoFullName}!`,
          "success"
        );
      } else if (syncStatus === "NEEDS_PERMISSION") {
        showAlert(
          "Accepted solution detected! Approve the commit above or on the LeetCode page.",
          "success"
        );
      } else if (syncStatus === "UNCHANGED") {
        showAlert(
          `Already up to date at ${res.scanResult.result.solutionPath}.`,
          "success"
        );
      } else if (syncStatus === "ERROR") {
        showAlert(res.scanResult.result.error || "Sync failed.", "error");
      }
      renderState(res.state);
    } catch (err) {
      showAlert(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Sync Current Tab";
    }
  });

  const openOptions = (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  };
  $("btn-open-options").addEventListener("click", openOptions);
  $("open-options-link").addEventListener("click", openOptions);
}

async function handleCommitPending(enableAutoCommit) {
  showAlert(null);
  const btn = enableAutoCommit ? $("btn-commit-auto") : $("btn-commit-pending");
  btn.disabled = true;
  try {
    if (customPathSaveTimer) {
      clearTimeout(customPathSaveTimer);
      customPathSaveTimer = null;
    }
    if ($("folder-strategy").value === FOLDER_STRATEGIES.CUSTOM) {
      await persistCustomPathPreferences();
    }
    const res = await sendMessage({
      type: "APPROVE_PENDING_COMMIT",
      enableAutoCommit,
      notifyOriginTab: true
    });
    if (res.status === "COMMITTED") {
      showAlert(`Committed ${res.solutionPath} to ${res.repoFullName}!`, "success");
    } else if (res.status === "UNCHANGED") {
      showAlert(`Already up to date at ${res.solutionPath}.`, "success");
    } else if (res.status === "ERROR") {
      showAlert(res.error, "error");
    }
    await loadInitialState();
  } catch (err) {
    showAlert(err.message, "error");
  } finally {
    btn.disabled = false;
  }
}

bindEvents();
loadInitialState();
