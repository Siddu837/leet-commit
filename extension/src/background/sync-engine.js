import { COMMIT_MODES } from "../lib/constants.js";
import {
  buildCommitFiles,
  buildTargetPaths,
  formatCommitMessage,
  normalizeDifficulty
} from "../lib/formatter.js";
import { validateRepoCoordinates } from "../lib/github.js";

export function computeSyncedStats(syncHistory = []) {
  const seen = new Map();
  for (const entry of syncHistory) {
    if (!entry || (entry.status !== "COMMITTED" && entry.status !== "UNCHANGED")) {
      continue;
    }
    const key = String(entry.titleSlug || entry.problemId || entry.title || "").trim();
    if (!key || seen.has(key)) continue;
    seen.set(key, normalizeDifficulty(entry.difficulty));
  }

  let easy = 0;
  let medium = 0;
  let hard = 0;
  for (const diff of seen.values()) {
    if (diff === "Easy") easy += 1;
    else if (diff === "Hard") hard += 1;
    else medium += 1;
  }

  return {
    total: seen.size,
    easy,
    medium,
    hard
  };
}

export class SyncEngine {
  constructor({ storage, github, onBadgeChange = () => {}, onNotifyTab = () => {} }) {
    this.storage = storage;
    this.github = github;
    this.onBadgeChange = onBadgeChange;
    this.onNotifyTab = onNotifyTab;
  }

  async getPublicState() {
    const state = await this.storage.getState();
    return {
      isConnected: Boolean(state.auth?.token && state.auth?.user?.login),
      authMethod: state.auth?.method || null,
      user: state.auth?.user || null,
      repo: state.repo || null,
      preferences: state.preferences,
      deviceFlow: state.deviceFlow
        ? {
            userCode: state.deviceFlow.userCode,
            verificationUri: state.deviceFlow.verificationUri,
            expiresAt: state.deviceFlow.expiresAt,
            interval: state.deviceFlow.interval
          }
        : null,
      pendingSubmission: state.pendingSubmission
        ? {
            submissionId: state.pendingSubmission.submissionId,
            problemId: state.pendingSubmission.problemId,
            title: state.pendingSubmission.title,
            titleSlug: state.pendingSubmission.titleSlug,
            difficulty: state.pendingSubmission.difficulty,
            lang: state.pendingSubmission.lang,
            langVerbose: state.pendingSubmission.langVerbose,
            runtime: state.pendingSubmission.runtime,
            memory: state.pendingSubmission.memory,
            receivedAt: state.pendingSubmission.receivedAt,
            targetPaths: buildTargetPaths(state.pendingSubmission, state.preferences)
          }
        : null,
      syncedStats: computeSyncedStats(state.syncHistory),
      leetcodeStats: state.leetcodeStats || null,
      syncHistory: state.syncHistory
    };
  }

  async updateLeetCodeStats(stats) {
    if (!stats || typeof stats !== "object") return null;
    const normalized = {
      username: String(stats.username || ""),
      total: Number(stats.total || 0),
      easy: Number(stats.easy || 0),
      medium: Number(stats.medium || 0),
      hard: Number(stats.hard || 0),
      updatedAt: Date.now()
    };
    await this.storage.updateState({ leetcodeStats: normalized });
    return normalized;
  }

  async connectWithPat(rawToken) {
    const token = String(rawToken || "").trim();
    if (!token) {
      throw new Error("Please enter a GitHub Personal Access Token.");
    }

    const user = await this.github.validateToken(token);
    const repos = await this.github.listRepositories(token);

    await this.storage.updateState({
      auth: {
        method: "pat",
        token,
        user
      },
      deviceFlow: null
    });

    await this.refreshBadge();
    return { user, repos };
  }

  async startDeviceFlow(rawClientId, rawScope = "public_repo") {
    const clientId = String(rawClientId || "").trim();
    if (!clientId) {
      throw new Error("Please provide your GitHub OAuth App Client ID.");
    }
    const scope = rawScope === "repo" ? "repo" : "public_repo";

    const flow = await this.github.requestDeviceCode(clientId, scope);
    const deviceFlow = {
      clientId,
      deviceCode: flow.deviceCode,
      userCode: flow.userCode,
      verificationUri: flow.verificationUri,
      expiresAt: Date.now() + flow.expiresIn * 1000,
      interval: flow.interval
    };

    await this.storage.updateState({ deviceFlow });
    return {
      userCode: deviceFlow.userCode,
      verificationUri: deviceFlow.verificationUri,
      expiresAt: deviceFlow.expiresAt,
      interval: deviceFlow.interval
    };
  }

  async pollDeviceFlow() {
    const state = await this.storage.getState();
    const flow = state.deviceFlow;
    if (!flow) {
      return { status: "idle" };
    }
    if (Date.now() > flow.expiresAt) {
      await this.storage.updateState({ deviceFlow: null });
      return { status: "error", error: "Device authorization code expired. Please try again." };
    }

    const result = await this.github.pollDeviceAccessToken(flow.clientId, flow.deviceCode);
    if (result.status === "complete") {
      const user = await this.github.validateToken(result.token);
      const repos = await this.github.listRepositories(result.token);

      await this.storage.updateState({
        auth: {
          method: "device_oauth",
          token: result.token,
          user
        },
        deviceFlow: null
      });
      await this.refreshBadge();
      return { status: "complete", user, repos };
    }

    if (result.status === "slow_down") {
      const nextInterval = Math.max(flow.interval + 5, result.interval || 10);
      await this.storage.updateState({
        deviceFlow: { ...flow, interval: nextInterval }
      });
      return { status: "pending", interval: nextInterval };
    }

    if (result.status === "pending") {
      return { status: "pending", interval: flow.interval };
    }

    await this.storage.updateState({ deviceFlow: null });
    return {
      status: "error",
      error: result.errorDescription || result.error || "GitHub authorization was cancelled."
    };
  }

  async cancelDeviceFlow() {
    await this.storage.updateState({ deviceFlow: null });
    return { ok: true };
  }

  async listRepositories() {
    const state = await this.storage.getState();
    if (!state.auth?.token) {
      throw new Error("GitHub account is not connected.");
    }
    return this.github.listRepositories(state.auth.token);
  }

  async createRepository({ name, description, isPrivate }) {
    const state = await this.storage.getState();
    if (!state.auth?.token) {
      throw new Error("GitHub account is not connected.");
    }
    const cleanName = String(name || "").trim();
    if (!cleanName) {
      throw new Error("Repository name is required.");
    }

    const repo = await this.github.createRepository(state.auth.token, {
      name: cleanName,
      description,
      isPrivate
    });

    await this.storage.updateState({
      repo: {
        owner: repo.owner,
        name: repo.name,
        fullName: repo.fullName,
        branch: repo.defaultBranch || "main",
        private: repo.private
      }
    });

    await this.refreshBadge();
    return repo;
  }

  async selectRepository(repoInput) {
    const coords = validateRepoCoordinates({
      owner: repoInput?.owner,
      repo: repoInput?.name,
      branch: repoInput?.branch || "main"
    });

    const repo = {
      owner: coords.owner,
      name: coords.repo,
      fullName: `${coords.owner}/${coords.repo}`,
      branch: coords.branch,
      private: Boolean(repoInput.private)
    };

    await this.storage.updateState({ repo });
    await this.refreshBadge();
    return repo;
  }

  async updatePreferences(patch) {
    const next = await this.storage.updateState({ preferences: patch });
    await this.refreshBadge();
    return next.preferences;
  }

  async disconnectGitHub() {
    await this.storage.updateState({
      auth: null,
      repo: null,
      deviceFlow: null
    });
    await this.refreshBadge();
    return { ok: true };
  }

  async testConnection() {
    const state = await this.storage.getState();
    if (!state.auth?.token) {
      return { ok: false, error: "Not connected to GitHub." };
    }
    const user = await this.github.validateToken(state.auth.token);
    let repoOk = false;
    if (state.repo?.owner && state.repo?.name) {
      await this.github.getRepository(state.auth.token, state.repo.owner, state.repo.name);
      repoOk = true;
    }
    return { ok: true, user, repoOk };
  }

  async handleSubmissionAccepted(submission, sourceTabId = null, { allowResync = false } = {}) {
    if (!submission || !submission.submissionId) {
      return { status: "ERROR", error: "Invalid submission payload." };
    }

    const state = await this.storage.getState();

    if (state.preferences.commitMode === COMMIT_MODES.DISABLED) {
      return { status: "DISABLED" };
    }

    const subIdStr = String(submission.submissionId);
    if (!allowResync && state.syncedSubmissionIds.includes(subIdStr)) {
      const { paths } = buildCommitFiles(submission, state.preferences);
      return {
        status: "UNCHANGED",
        solutionPath: paths.solutionPath
      };
    }

    const isReadyToCommit = Boolean(
      state.auth?.token && state.repo?.owner && state.repo?.name
    );

    if (!isReadyToCommit) {
      await this.storage.updateState({
        pendingSubmission: {
          ...submission,
          sourceTabId,
          receivedAt: Date.now()
        }
      });
      await this.onBadgeChange({ text: "!", color: "#f59e0b" });
      return {
        status: "NEEDS_GITHUB_CONNECTION",
        submissionId: subIdStr
      };
    }

    const { paths } = buildCommitFiles(submission, state.preferences);

    if (state.preferences.commitMode === COMMIT_MODES.ASK) {
      await this.storage.updateState({
        pendingSubmission: {
          ...submission,
          sourceTabId,
          receivedAt: Date.now()
        }
      });
      await this.onBadgeChange({ text: "?", color: "#38bdf8" });
      return {
        status: "NEEDS_PERMISSION",
        solutionPath: paths.solutionPath,
        targetSummary: `${state.repo.fullName} (${state.repo.branch})`
      };
    }

    return this.performCommit(state, submission);
  }

  async approvePendingCommit({ submissionId = null, enableAutoCommit = false, notifyOriginTab = false } = {}) {
    if (enableAutoCommit) {
      await this.storage.updateState({
        preferences: { commitMode: COMMIT_MODES.AUTO }
      });
    }

    const state = await this.storage.getState();
    const pending = state.pendingSubmission;
    if (!pending) {
      return { status: "ERROR", error: "No pending submission found." };
    }
    if (submissionId && String(pending.submissionId) !== String(submissionId)) {
      return { status: "ERROR", error: "Pending submission mismatch." };
    }

    if (!state.auth?.token || !state.repo?.owner || !state.repo?.name) {
      return { status: "NEEDS_GITHUB_CONNECTION", submissionId: pending.submissionId };
    }

    const result = await this.performCommit(state, pending);

    if (notifyOriginTab && pending.sourceTabId && (result.status === "COMMITTED" || result.status === "UNCHANGED")) {
      await this.onNotifyTab(pending.sourceTabId, {
        type: "SYNC_RESULT_NOTIFICATION",
        result,
        submission: {
          submissionId: pending.submissionId,
          title: pending.title,
          problemId: pending.problemId,
          langVerbose: pending.langVerbose
        }
      });
    }

    return result;
  }

  async dismissPendingCommit(submissionId = null) {
    const state = await this.storage.getState();
    if (
      !state.pendingSubmission ||
      !submissionId ||
      String(state.pendingSubmission.submissionId) === String(submissionId)
    ) {
      await this.storage.updateState({ pendingSubmission: null });
      await this.refreshBadge();
    }
    return { ok: true };
  }

  async performCommit(state, submission) {
    const { paths, files } = buildCommitFiles(submission, state.preferences);
    const message = formatCommitMessage(
      submission,
      state.preferences.commitMessageTemplate
    );

    try {
      const commitRes = await this.github.commitFiles(state.auth.token, {
        owner: state.repo.owner,
        repo: state.repo.name,
        branch: state.repo.branch || "main",
        message,
        files,
        skipIfUnchanged: state.preferences.skipIfUnchanged
      });

      if (commitRes.status === "UNCHANGED") {
        await this.storage.updateState((curr) => ({
          pendingSubmission:
            curr.pendingSubmission?.submissionId === submission.submissionId
              ? null
              : curr.pendingSubmission
        }));
        await this.storage.appendSyncHistory({
          id: `${submission.submissionId}-${Date.now()}`,
          submissionId: String(submission.submissionId),
          problemId: submission.problemId,
          title: submission.title,
          titleSlug: submission.titleSlug,
          difficulty: submission.difficulty,
          lang: submission.langVerbose || submission.lang,
          repoFullName: state.repo.fullName,
          branch: state.repo.branch || "main",
          solutionPath: paths.solutionPath,
          status: "UNCHANGED",
          fileUrl: commitRes.fileUrl,
          timestamp: Date.now()
        });
        await this.refreshBadge();

        return {
          status: "UNCHANGED",
          solutionPath: paths.solutionPath,
          fileUrl: commitRes.fileUrl,
          repoFullName: state.repo.fullName
        };
      }

      await this.storage.updateState((curr) => ({
        pendingSubmission:
          curr.pendingSubmission?.submissionId === submission.submissionId
            ? null
            : curr.pendingSubmission
      }));

      await this.storage.appendSyncHistory({
        id: `${submission.submissionId}-${Date.now()}`,
        submissionId: String(submission.submissionId),
        problemId: submission.problemId,
        title: submission.title,
        titleSlug: submission.titleSlug,
        difficulty: submission.difficulty,
        lang: submission.langVerbose || submission.lang,
        runtime: submission.runtime,
        memory: submission.memory,
        repoFullName: state.repo.fullName,
        branch: state.repo.branch || "main",
        solutionPath: paths.solutionPath,
        commitSha: commitRes.commitSha,
        commitUrl: commitRes.commitUrl,
        status: "COMMITTED",
        timestamp: Date.now()
      });

      await this.refreshBadge();

      return {
        status: "COMMITTED",
        commitSha: commitRes.commitSha,
        commitUrl: commitRes.commitUrl,
        repoFullName: state.repo.fullName,
        solutionPath: paths.solutionPath
      };
    } catch (err) {
      const errorMsg = err?.message || "Failed to push commit to GitHub.";
      await this.storage.appendSyncHistory({
        id: `${submission.submissionId}-${Date.now()}`,
        submissionId: String(submission.submissionId),
        problemId: submission.problemId,
        title: submission.title,
        titleSlug: submission.titleSlug,
        difficulty: submission.difficulty,
        lang: submission.langVerbose || submission.lang,
        repoFullName: state.repo.fullName,
        branch: state.repo.branch || "main",
        solutionPath: paths.solutionPath,
        status: "ERROR",
        error: errorMsg,
        timestamp: Date.now()
      });
      await this.onBadgeChange({ text: "ERR", color: "#ef4444" });

      return {
        status: "ERROR",
        error: errorMsg,
        solutionPath: paths.solutionPath
      };
    }
  }

  async refreshBadge() {
    const state = await this.storage.getState();
    if (state.pendingSubmission) {
      const isConnected = Boolean(state.auth?.token && state.repo?.owner);
      await this.onBadgeChange(
        isConnected
          ? { text: "?", color: "#38bdf8" }
          : { text: "!", color: "#f59e0b" }
      );
      return;
    }
    await this.onBadgeChange({ text: "", color: "#10b981" });
  }
}
