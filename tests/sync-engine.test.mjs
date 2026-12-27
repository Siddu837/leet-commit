import test from "node:test";
import assert from "node:assert/strict";

import { ExtensionStorage } from "../extension/src/lib/storage.js";
import { SyncEngine } from "../extension/src/background/sync-engine.js";
import { COMMIT_MODES } from "../extension/src/lib/constants.js";

function createMemoryStorageArea() {
  const store = {};
  return {
    async get(key) {
      return { [key]: store[key] };
    },
    async set(obj) {
      Object.assign(store, obj);
    }
  };
}

function makeSubmission(id = "1001") {
  return {
    submissionId: id,
    problemId: "1",
    title: "Two Sum",
    titleSlug: "two-sum",
    difficulty: "Easy",
    code: "class Solution:\n    def twoSum(self, nums, target):\n        return [0, 1]\n",
    lang: "python3",
    langVerbose: "Python3",
    runtime: "42 ms",
    memory: "16.5 MB"
  };
}

test("SyncEngine queues submission when disconnected, then commits after GitHub connect & permission", async () => {
  const storage = new ExtensionStorage(createMemoryStorageArea());
  const badges = [];
  const tabMessages = [];
  let commitCalls = 0;

  const mockGithub = {
    async validateToken(token) {
      assert.equal(token, "ghp_valid");
      return { login: "alice", name: "Alice", avatarUrl: "", htmlUrl: "https://github.com/alice" };
    },
    async listRepositories() {
      return [];
    },
    async createRepository(_token, { name, isPrivate }) {
      return {
        owner: "alice",
        name,
        fullName: `alice/${name}`,
        defaultBranch: "main",
        private: isPrivate
      };
    },
    async commitFiles(_token, payload) {
      commitCalls += 1;
      assert.equal(payload.owner, "alice");
      assert.equal(payload.repo, "leetcode-solutions");
      return {
        status: "COMMITTED",
        commitSha: "abc1234",
        commitUrl: "https://github.com/alice/leetcode-solutions/commit/abc1234",
        repoFullName: "alice/leetcode-solutions",
        branch: "main"
      };
    }
  };

  const engine = new SyncEngine({
    storage,
    github: mockGithub,
    onBadgeChange: (b) => badges.push(b),
    onNotifyTab: (tabId, msg) => tabMessages.push({ tabId, msg })
  });

  // 1. Accepted before GitHub connection -> queued with NEEDS_GITHUB_CONNECTION
  const subRes = await engine.handleSubmissionAccepted(makeSubmission("501"), 77);
  assert.equal(subRes.status, "NEEDS_GITHUB_CONNECTION");
  assert.equal(badges.at(-1).text, "!");

  // 2. User connects GitHub and creates repo
  await engine.connectWithPat("ghp_valid");
  await engine.createRepository({ name: "leetcode-solutions", isPrivate: false });

  // 3. User grants auto-commit permission and commits the pending submission
  const approveRes = await engine.approvePendingCommit({
    submissionId: "501",
    enableAutoCommit: true,
    notifyOriginTab: true
  });
  assert.equal(approveRes.status, "COMMITTED");
  assert.equal(commitCalls, 1);
  assert.equal(tabMessages.length, 1);
  assert.equal(tabMessages[0].tabId, 77);
  assert.equal(tabMessages[0].msg.result.status, "COMMITTED");

  const publicState = await engine.getPublicState();
  assert.equal(publicState.pendingSubmission, null);
  assert.equal(publicState.preferences.commitMode, COMMIT_MODES.AUTO);
  assert.equal(publicState.syncHistory.length, 1);

  // 4. Subsequent accepted submission commits automatically without prompting
  const secondRes = await engine.handleSubmissionAccepted(makeSubmission("502"), 77);
  assert.equal(secondRes.status, "COMMITTED");
  assert.equal(commitCalls, 2);

  // 5. Duplicate submissionId is skipped
  const dupRes = await engine.handleSubmissionAccepted(makeSubmission("502"), 77);
  assert.equal(dupRes.status, "UNCHANGED");
  assert.equal(commitCalls, 2);
});

test("SyncEngine respects ask-before-commit mode and dismiss action", async () => {
  const storage = new ExtensionStorage(createMemoryStorageArea());
  await storage.updateState({
    auth: { method: "pat", token: "tok", user: { login: "bob" } },
    repo: { owner: "bob", name: "lc", fullName: "bob/lc", branch: "main", private: false },
    preferences: { commitMode: COMMIT_MODES.ASK }
  });

  let commitCalls = 0;
  const engine = new SyncEngine({
    storage,
    github: {
      async commitFiles() {
        commitCalls += 1;
        return { status: "COMMITTED", commitSha: "1", commitUrl: "https://gh/1", repoFullName: "bob/lc" };
      }
    }
  });

  const res = await engine.handleSubmissionAccepted(makeSubmission("900"), 12);
  assert.equal(res.status, "NEEDS_PERMISSION");
  assert.equal(commitCalls, 0);

  await engine.dismissPendingCommit("900");
  const state = await engine.getPublicState();
  assert.equal(state.pendingSubmission, null);
});

test("SyncEngine ignores submissions when paused and records errors on API failure", async () => {
  const storage = new ExtensionStorage(createMemoryStorageArea());
  await storage.updateState({
    auth: { method: "pat", token: "tok", user: { login: "bob" } },
    repo: { owner: "bob", name: "lc", fullName: "bob/lc", branch: "main", private: false },
    preferences: { commitMode: COMMIT_MODES.DISABLED }
  });

  const engine = new SyncEngine({
    storage,
    github: {
      async commitFiles() {
        throw new Error("Bad credentials");
      }
    }
  });

  const paused = await engine.handleSubmissionAccepted(makeSubmission("901"));
  assert.equal(paused.status, "DISABLED");

  await engine.updatePreferences({ commitMode: COMMIT_MODES.AUTO });
  const failed = await engine.handleSubmissionAccepted(makeSubmission("902"));
  assert.equal(failed.status, "ERROR");
  assert.equal(failed.error, "Bad credentials");

  const state = await engine.getPublicState();
  assert.equal(state.syncHistory[0].status, "ERROR");
});

test("SyncEngine computes unique difficulty solved stats and updates pending custom paths live", async () => {
  const storage = new ExtensionStorage(createMemoryStorageArea());
  await storage.updateState({
    auth: { method: "pat", token: "tok", user: { login: "alice" } },
    repo: { owner: "alice", name: "java", fullName: "alice/java", branch: "main", private: false },
    preferences: { commitMode: COMMIT_MODES.ASK },
    syncHistory: [
      { titleSlug: "two-sum", problemId: "1", difficulty: "Easy", status: "COMMITTED" },
      { titleSlug: "two-sum", problemId: "1", difficulty: "Easy", status: "UNCHANGED" }, // duplicate problem
      { titleSlug: "add-two-numbers", problemId: "2", difficulty: "Medium", status: "COMMITTED" },
      { titleSlug: "total-appeal-of-a-string", problemId: "2262", difficulty: "Hard", status: "COMMITTED" },
      { titleSlug: "failed-prob", problemId: "99", difficulty: "Hard", status: "ERROR" } // errors excluded
    ]
  });

  const engine = new SyncEngine({ storage, github: {} });
  await engine.handleSubmissionAccepted(makeSubmission("555"), 10);

  await engine.updatePreferences({
    folderStrategy: "custom",
    customFolderTemplate: "practice/{difficulty}",
    customFileTemplate: "two-for-sum.py"
  });

  const publicState = await engine.getPublicState();
  assert.deepEqual(publicState.syncedStats, {
    total: 3,
    easy: 1,
    medium: 1,
    hard: 1
  });
  assert.equal(
    publicState.pendingSubmission.targetPaths.solutionPath,
    "practice/Easy/two-for-sum.py"
  );
});
