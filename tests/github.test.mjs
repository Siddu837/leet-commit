import test from "node:test";
import assert from "node:assert/strict";

import {
  decodeUtf8Base64,
  encodeUtf8Base64,
  GitHubClient,
  GitHubError
} from "../extension/src/lib/github.js";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

test("UTF-8 base64 encoding and decoding handles Unicode safely", () => {
  const original = "// 复杂度 O(n) → ≤ 10⁴ ✅\nprint('你好世界')\n";
  const b64 = encodeUtf8Base64(original);
  assert.equal(decodeUtf8Base64(b64), original);
});

test("validateToken, listRepositories, and createRepository call expected GitHub API endpoints", async () => {
  const calls = [];
  const client = new GitHubClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith("/user")) {
        return jsonResponse({ login: "octocat", name: "The Octocat", avatar_url: "https://a/b.png" });
      }
      if (url.includes("/user/repos") && init.method === "GET") {
        return jsonResponse([
          {
            owner: { login: "octocat" },
            name: "leetcode",
            full_name: "octocat/leetcode",
            default_branch: "main",
            private: false,
            html_url: "https://github.com/octocat/leetcode"
          }
        ]);
      }
      if (url.endsWith("/user/repos") && init.method === "POST") {
        return jsonResponse(
          {
            owner: { login: "octocat" },
            name: "lc-sync",
            full_name: "octocat/lc-sync",
            default_branch: "main",
            private: true,
            html_url: "https://github.com/octocat/lc-sync"
          },
          201
        );
      }
      throw new Error(`Unexpected URL ${url}`);
    }
  });

  const user = await client.validateToken("ghp_test");
  assert.equal(user.login, "octocat");

  const repos = await client.listRepositories("ghp_test");
  assert.equal(repos.length, 1);
  assert.equal(repos[0].fullName, "octocat/leetcode");

  const created = await client.createRepository("ghp_test", {
    name: "lc-sync",
    isPrivate: true
  });
  assert.equal(created.private, true);
  assert.equal(calls.at(-1).body.auto_init, true);
});

test("commitFiles creates an atomic multi-file commit via Git Data API", async () => {
  const calls = [];
  const client = new GitHubClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });

      if (url.includes("/contents/")) {
        return jsonResponse({ message: "Not Found" }, 404);
      }
      if (url.endsWith("/git/ref/heads/main") && init.method === "GET") {
        return jsonResponse({ object: { sha: "parent_commit_sha" } });
      }
      if (url.endsWith("/git/commits/parent_commit_sha")) {
        return jsonResponse({ tree: { sha: "base_tree_sha" } });
      }
      if (url.endsWith("/git/blobs")) {
        return jsonResponse({ sha: `blob_${calls.length}` }, 201);
      }
      if (url.endsWith("/git/trees")) {
        return jsonResponse({ sha: "new_tree_sha" }, 201);
      }
      if (url.endsWith("/git/commits") && init.method === "POST") {
        return jsonResponse({ sha: "new_commit_sha" }, 201);
      }
      if (url.endsWith("/git/refs/heads/main") && init.method === "PATCH") {
        return jsonResponse({ object: { sha: "new_commit_sha" } });
      }
      throw new Error(`Unexpected request: ${init.method} ${url}`);
    }
  });

  const res = await client.commitFiles("ghp_test", {
    owner: "octocat",
    repo: "leetcode",
    branch: "main",
    message: "feat(two-sum): solve 1. Two Sum [Python3]",
    files: [
      { path: "0001-two-sum/two-sum.py", content: "print(1)\n" },
      { path: "0001-two-sum/README.md", content: "# Two Sum\n" }
    ]
  });

  assert.equal(res.status, "COMMITTED");
  assert.equal(res.commitSha, "new_commit_sha");
  assert.equal(res.commitUrl, "https://github.com/octocat/leetcode/commit/new_commit_sha");

  const treeCall = calls.find((c) => c.url.endsWith("/git/trees"));
  assert.equal(treeCall.body.base_tree, "base_tree_sha");
  assert.equal(treeCall.body.tree.length, 2);
});

test("commitFiles skips commit when solution code is unchanged and README exists", async () => {
  const client = new GitHubClient({
    fetchImpl: async (url) => {
      if (url.includes("/contents/0001-two-sum/two-sum.py")) {
        return jsonResponse({
          sha: "file_sha",
          content: encodeUtf8Base64("print(1)\n"),
          html_url: "https://github.com/octocat/leetcode/blob/main/0001-two-sum/two-sum.py"
        });
      }
      if (url.includes("/contents/0001-two-sum/README.md")) {
        return jsonResponse({
          sha: "readme_sha",
          content: encodeUtf8Base64("# Old Stats\n")
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    }
  });

  const res = await client.commitFiles("ghp_test", {
    owner: "octocat",
    repo: "leetcode",
    branch: "main",
    message: "feat(two-sum): solve 1. Two Sum",
    files: [
      { path: "0001-two-sum/two-sum.py", content: "print(1)\n" },
      { path: "0001-two-sum/README.md", content: "# New Stats\n" }
    ],
    skipIfUnchanged: true
  });

  assert.equal(res.status, "UNCHANGED");
});

test("commitFiles bootstraps empty repository on 409 conflict", async () => {
  let bootstrapped = false;
  const client = new GitHubClient({
    fetchImpl: async (url, init) => {
      if (url.includes("/contents/README.md") && init.method === "PUT") {
        bootstrapped = true;
        return jsonResponse({ content: { sha: "init_sha" } }, 201);
      }
      if (url.includes("/contents/")) {
        return jsonResponse({ message: "Git Repository is empty." }, 409);
      }
      if (url.endsWith("/git/ref/heads/main") && init.method === "GET") {
        if (!bootstrapped) {
          return jsonResponse({ message: "Git Repository is empty." }, 409);
        }
        return jsonResponse({ object: { sha: "init_commit_sha" } });
      }
      if (url.endsWith("/git/commits/init_commit_sha")) {
        return jsonResponse({ tree: { sha: "init_tree_sha" } });
      }
      if (url.endsWith("/git/blobs")) {
        return jsonResponse({ sha: "blob_sha" }, 201);
      }
      if (url.endsWith("/git/trees")) {
        return jsonResponse({ sha: "tree_sha" }, 201);
      }
      if (url.endsWith("/git/commits") && init.method === "POST") {
        return jsonResponse({ sha: "final_commit_sha" }, 201);
      }
      if (url.endsWith("/git/refs/heads/main") && init.method === "PATCH") {
        return jsonResponse({ object: { sha: "final_commit_sha" } });
      }
      throw new Error(`Unexpected request: ${init.method} ${url}`);
    }
  });

  const res = await client.commitFiles("ghp_test", {
    owner: "octocat",
    repo: "empty-repo",
    branch: "main",
    message: "feat: first solution",
    files: [{ path: "0001-two-sum/two-sum.py", content: "print(1)\n" }]
  });

  assert.equal(bootstrapped, true);
  assert.equal(res.status, "COMMITTED");
  assert.equal(res.commitSha, "final_commit_sha");
});

test("Device OAuth flow handles code request, pending, slow_down, complete, and errors", async () => {
  let pollStep = 0;
  const client = new GitHubClient({
    fetchImpl: async (url) => {
      if (url.endsWith("/login/device/code")) {
        return jsonResponse({
          device_code: "dev_123",
          user_code: "ABCD-EFGH",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5
        });
      }
      if (url.endsWith("/login/oauth/access_token")) {
        pollStep += 1;
        if (pollStep === 1) return jsonResponse({ error: "authorization_pending" });
        if (pollStep === 2) return jsonResponse({ error: "slow_down", interval: 10 });
        if (pollStep === 3) return jsonResponse({ access_token: "gho_live_token", scope: "repo" });
        return jsonResponse({ error: "access_denied", error_description: "User denied" });
      }
      throw new Error(`Unexpected URL ${url}`);
    }
  });

  const flow = await client.requestDeviceCode("client_abc");
  assert.equal(flow.userCode, "ABCD-EFGH");

  assert.equal((await client.pollDeviceAccessToken("client_abc", "dev_123")).status, "pending");
  const slow = await client.pollDeviceAccessToken("client_abc", "dev_123");
  assert.equal(slow.status, "slow_down");
  assert.equal(slow.interval, 10);

  const done = await client.pollDeviceAccessToken("client_abc", "dev_123");
  assert.equal(done.status, "complete");
  assert.equal(done.token, "gho_live_token");

  const denied = await client.pollDeviceAccessToken("client_abc", "dev_123");
  assert.equal(denied.status, "error");
  assert.equal(denied.error, "access_denied");
});

test("GitHubClient surfaces unauthorized error with status 401", async () => {
  const client = new GitHubClient({
    fetchImpl: async () => jsonResponse({ message: "Bad credentials" }, 401)
  });

  await assert.rejects(
    () => client.validateToken("bad_token"),
    (err) => err instanceof GitHubError && err.status === 401 && err.code === "UNAUTHORIZED"
  );
});
