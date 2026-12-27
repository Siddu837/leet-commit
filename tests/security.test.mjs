import test from "node:test";
import assert from "node:assert/strict";

import { assertAuthorizedSender } from "../extension/src/background/message-guard.js";
import { GitHubError, validateRepoCoordinates } from "../extension/src/lib/github.js";

test("assertAuthorizedSender enforces strict privilege separation between content scripts and extension UI", () => {
  const ctx = {
    extensionId: "ext123",
    extensionOrigin: "chrome-extension://ext123/"
  };

  // Allowed content-script messages from LeetCode tab
  for (const allowedType of [
    "SUBMISSION_ACCEPTED",
    "APPROVE_PENDING_COMMIT",
    "DISMISS_PENDING_COMMIT",
    "OPEN_CONNECT_WINDOW",
    "UPDATE_LEETCODE_STATS"
  ]) {
    assert.equal(
      assertAuthorizedSender(
        allowedType,
        { id: "ext123", tab: { url: "https://leetcode.com/problems/two-sum/" } },
        ctx
      ),
      true
    );
  }

  // Privileged actions MUST be rejected when called from a content script tab
  for (const privilegedType of [
    "GET_STATE",
    "CONNECT_WITH_PAT",
    "START_DEVICE_FLOW",
    "CREATE_REPO",
    "SELECT_REPO",
    "UPDATE_PREFERENCES",
    "DISCONNECT_GITHUB",
    "CLEAR_HISTORY",
    "TEST_CONNECTION"
  ]) {
    assert.throws(
      () =>
        assertAuthorizedSender(
          privilegedType,
          { id: "ext123", tab: { url: "https://leetcode.com/problems/two-sum/" } },
          ctx
        ),
      /Privilege denied/
    );
  }

  // Non-LeetCode tab rejected even for submission events
  assert.throws(
    () =>
      assertAuthorizedSender(
        "SUBMISSION_ACCEPTED",
        { id: "ext123", tab: { url: "https://evil.example.com/" } },
        ctx
      ),
    /Unauthorized content script origin/
  );

  // Foreign extension ID rejected
  assert.throws(
    () =>
      assertAuthorizedSender(
        "GET_STATE",
        { id: "other_ext", url: "chrome-extension://other_ext/popup.html" },
        ctx
      ),
    /Unauthorized extension sender/
  );

  // Trusted extension UI page allowed for privileged actions
  assert.equal(
    assertAuthorizedSender(
      "CONNECT_WITH_PAT",
      { id: "ext123", url: "chrome-extension://ext123/src/popup/popup.html" },
      ctx
    ),
    true
  );
});

test("validateRepoCoordinates rejects malformed or traversal GitHub coordinates", () => {
  assert.deepEqual(
    validateRepoCoordinates({ owner: "octocat", repo: "leet-code_1.0", branch: "main" }),
    { owner: "octocat", repo: "leet-code_1.0", branch: "main" }
  );

  assert.throws(
    () => validateRepoCoordinates({ owner: "../evil", repo: "repo", branch: "main" }),
    (err) => err instanceof GitHubError && err.code === "INVALID_INPUT"
  );
  assert.throws(
    () => validateRepoCoordinates({ owner: "octocat", repo: "a/b", branch: "main" }),
    (err) => err instanceof GitHubError && err.code === "INVALID_INPUT"
  );
  assert.throws(
    () => validateRepoCoordinates({ owner: "octocat", repo: "repo", branch: "main..evil" }),
    (err) => err instanceof GitHubError && err.code === "INVALID_INPUT"
  );
});
