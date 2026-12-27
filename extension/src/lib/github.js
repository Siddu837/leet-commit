import {
  GITHUB_API_BASE,
  GITHUB_API_VERSION,
  GITHUB_WEB_BASE
} from "./constants.js";

export function encodeUtf8Base64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ""));
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function decodeUtf8Base64(base64) {
  const cleaned = String(base64 || "").replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function encodePathSegments(path) {
  return String(path)
    .split("/")
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

const VALID_GH_IDENT_RE = /^[a-zA-Z0-9._-]+$/;

export function validateRepoCoordinates({ owner, repo, branch = "main" }) {
  const cleanOwner = String(owner || "").trim();
  const cleanRepo = String(repo || "").trim();
  const cleanBranch = String(branch || "main").trim();

  if (
    !cleanOwner ||
    cleanOwner === "." ||
    cleanOwner === ".." ||
    !VALID_GH_IDENT_RE.test(cleanOwner)
  ) {
    throw new GitHubError("Invalid GitHub repository owner.", { code: "INVALID_INPUT" });
  }
  if (
    !cleanRepo ||
    cleanRepo === "." ||
    cleanRepo === ".." ||
    !VALID_GH_IDENT_RE.test(cleanRepo)
  ) {
    throw new GitHubError("Invalid GitHub repository name.", { code: "INVALID_INPUT" });
  }
  if (
    !cleanBranch ||
    cleanBranch.startsWith("/") ||
    cleanBranch.endsWith("/") ||
    cleanBranch.includes("..") ||
    cleanBranch.includes("@{") ||
    /[\x00-\x1f\s~^:?*\[\\]/.test(cleanBranch)
  ) {
    throw new GitHubError("Invalid Git branch name.", { code: "INVALID_INPUT" });
  }

  return { owner: cleanOwner, repo: cleanRepo, branch: cleanBranch };
}

export class GitHubError extends Error {
  constructor(message, { status = 0, code = "GITHUB_ERROR", details = null } = {}) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class GitHubClient {
  constructor({ fetchImpl = (...args) => fetch(...args) } = {}) {
    this.fetch = fetchImpl;
  }

  async request(path, { token, method = "GET", body = null, baseUrl = GITHUB_API_BASE } = {}) {
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (body !== null) {
      headers["Content-Type"] = "application/json";
    }

    const res = await this.fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined
    });

    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: text };
      }
    }

    if (!res.ok) {
      const msg = data?.message || `GitHub API error (HTTP ${res.status})`;
      const code =
        res.status === 401
          ? "UNAUTHORIZED"
          : res.status === 403
            ? "FORBIDDEN"
            : res.status === 404
              ? "NOT_FOUND"
              : res.status === 409
                ? "CONFLICT"
                : "GITHUB_API_ERROR";
      throw new GitHubError(msg, { status: res.status, code, details: data });
    }

    return data;
  }

  async validateToken(token) {
    const user = await this.request("/user", { token });
    return {
      login: user.login,
      name: user.name || user.login,
      avatarUrl: user.avatar_url || "",
      htmlUrl: user.html_url || `${GITHUB_WEB_BASE}/${user.login}`
    };
  }

  async listRepositories(token, { perPage = 100 } = {}) {
    const repos = await this.request(
      `/user/repos?sort=updated&direction=desc&per_page=${perPage}&affiliation=owner,collaborator`,
      { token }
    );
    return (Array.isArray(repos) ? repos : []).map((r) => ({
      owner: r.owner?.login || "",
      name: r.name,
      fullName: r.full_name,
      defaultBranch: r.default_branch || "main",
      private: Boolean(r.private),
      htmlUrl: r.html_url,
      permissions: r.permissions || null
    }));
  }

  async createRepository(token, { name, description = "LeetCode solutions synced with LeetCommit", isPrivate = false }) {
    const repo = await this.request("/user/repos", {
      token,
      method: "POST",
      body: {
        name,
        description,
        private: Boolean(isPrivate),
        auto_init: true
      }
    });

    return {
      owner: repo.owner?.login || "",
      name: repo.name,
      fullName: repo.full_name,
      defaultBranch: repo.default_branch || "main",
      private: Boolean(repo.private),
      htmlUrl: repo.html_url
    };
  }

  async getRepository(token, owner, repo) {
    const coords = validateRepoCoordinates({ owner, repo });
    return this.request(
      `/repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.repo)}`,
      { token }
    );
  }

  async getFileContent(token, owner, repo, path, branch) {
    const coords = validateRepoCoordinates({ owner, repo, branch: branch || "main" });
    const encodedPath = encodePathSegments(path);
    const refQuery = branch ? `?ref=${encodeURIComponent(coords.branch)}` : "";
    try {
      const data = await this.request(
        `/repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.repo)}/contents/${encodedPath}${refQuery}`,
        { token }
      );
      if (Array.isArray(data) || !data?.content) return null;
      return {
        sha: data.sha,
        content: decodeUtf8Base64(data.content),
        htmlUrl: data.html_url || null
      };
    } catch (err) {
      if (err instanceof GitHubError && (err.status === 404 || err.status === 409)) {
        return null;
      }
      throw err;
    }
  }

  async upsertSingleFileViaContentsApi(token, { owner, repo, branch, path, content, message, sha = null }) {
    const encodedPath = encodePathSegments(path);
    const payload = {
      message,
      content: encodeUtf8Base64(content),
      branch
    };
    if (sha) {
      payload.sha = sha;
    }
    return this.request(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
      { token, method: "PUT", body: payload }
    );
  }

  async ensureBranchRef(token, owner, repo, branch) {
    const ownerEnc = encodeURIComponent(owner);
    const repoEnc = encodeURIComponent(repo);
    const refPath = `/repos/${ownerEnc}/${repoEnc}/git/ref/heads/${encodePathSegments(branch)}`;

    try {
      return await this.request(refPath, { token });
    } catch (err) {
      if (!(err instanceof GitHubError) || (err.status !== 404 && err.status !== 409)) {
        throw err;
      }

      // 409 means the repository has zero commits / empty git object store.
      if (err.status === 409) {
        await this.upsertSingleFileViaContentsApi(token, {
          owner,
          repo,
          branch,
          path: "README.md",
          content: "# Coding Solutions\n\nPersonal solutions synced with **LeetCommit**.\n",
          message: "chore: initialize repository for LeetCommit"
        });
        return this.request(refPath, { token });
      }

      // 404: branch does not exist yet — check repository default branch or empty state
      const repoInfo = await this.getRepository(token, owner, repo);
      const defaultBranch = repoInfo.default_branch || "main";

      try {
        const defaultRef = await this.request(
          `/repos/${ownerEnc}/${repoEnc}/git/ref/heads/${encodePathSegments(defaultBranch)}`,
          { token }
        );
        const created = await this.request(`/repos/${ownerEnc}/${repoEnc}/git/refs`, {
          token,
          method: "POST",
          body: {
            ref: `refs/heads/${branch}`,
            sha: defaultRef.object.sha
          }
        });
        return created;
      } catch (innerErr) {
        if (innerErr instanceof GitHubError && (innerErr.status === 404 || innerErr.status === 409)) {
          await this.upsertSingleFileViaContentsApi(token, {
            owner,
            repo,
            branch,
            path: "README.md",
            content: "# Coding Solutions\n\nPersonal solutions synced with **LeetCommit**.\n",
            message: "chore: initialize repository for LeetCommit"
          });
          return this.request(refPath, { token });
        }
        throw innerErr;
      }
    }
  }

  async commitFiles(token, { owner, repo, branch = "main", message, files, skipIfUnchanged = true }) {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error("No files provided for commit.");
    }
    const coords = validateRepoCoordinates({ owner, repo, branch });
    owner = coords.owner;
    repo = coords.repo;
    branch = coords.branch;

    if (skipIfUnchanged) {
      const existingChecks = await Promise.all(
        files.map((file) => this.getFileContent(token, owner, repo, file.path, branch))
      );
      const primaryUnchanged =
        existingChecks[0] && existingChecks[0].content === files[0].content;
      const allAdditionalExist = existingChecks.slice(1).every((item) => Boolean(item));
      if (primaryUnchanged && allAdditionalExist) {
        return {
          status: "UNCHANGED",
          fileUrl: existingChecks[0]?.htmlUrl || `${GITHUB_WEB_BASE}/${owner}/${repo}/blob/${branch}/${files[0].path}`
        };
      }
    }

    const ownerEnc = encodeURIComponent(owner);
    const repoEnc = encodeURIComponent(repo);

    // Ensure target branch exists (and bootstrap empty repos safely)
    const refData = await this.ensureBranchRef(token, owner, repo, branch);
    const parentCommitSha = refData.object.sha;

    const parentCommit = await this.request(
      `/repos/${ownerEnc}/${repoEnc}/git/commits/${parentCommitSha}`,
      { token }
    );
    const baseTreeSha = parentCommit.tree.sha;

    // Create blobs in parallel
    const blobEntries = await Promise.all(
      files.map(async (file) => {
        const blob = await this.request(`/repos/${ownerEnc}/${repoEnc}/git/blobs`, {
          token,
          method: "POST",
          body: {
            content: encodeUtf8Base64(file.content),
            encoding: "base64"
          }
        });
        return {
          path: file.path,
          mode: "100644",
          type: "blob",
          sha: blob.sha
        };
      })
    );

    const newTree = await this.request(`/repos/${ownerEnc}/${repoEnc}/git/trees`, {
      token,
      method: "POST",
      body: {
        base_tree: baseTreeSha,
        tree: blobEntries
      }
    });

    const newCommit = await this.request(`/repos/${ownerEnc}/${repoEnc}/git/commits`, {
      token,
      method: "POST",
      body: {
        message,
        tree: newTree.sha,
        parents: [parentCommitSha]
      }
    });

    await this.request(
      `/repos/${ownerEnc}/${repoEnc}/git/refs/heads/${encodePathSegments(branch)}`,
      {
        token,
        method: "PATCH",
        body: {
          sha: newCommit.sha,
          force: false
        }
      }
    );

    return {
      status: "COMMITTED",
      commitSha: newCommit.sha,
      commitUrl: `${GITHUB_WEB_BASE}/${owner}/${repo}/commit/${newCommit.sha}`,
      repoFullName: `${owner}/${repo}`,
      branch
    };
  }

  async requestDeviceCode(clientId, scope = "repo") {
    const res = await this.fetch(`${GITHUB_WEB_BASE}/login/device/code`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        client_id: clientId,
        scope
      })
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      throw new GitHubError(
        data?.error_description || data?.error || `Device code request failed (${res.status})`,
        { status: res.status, code: "OAUTH_DEVICE_ERROR", details: data }
      );
    }
    return {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri || `${GITHUB_WEB_BASE}/login/device`,
      expiresIn: Number(data.expires_in || 900),
      interval: Number(data.interval || 5)
    };
  }

  async pollDeviceAccessToken(clientId, deviceCode) {
    const res = await this.fetch(`${GITHUB_WEB_BASE}/login/oauth/access_token`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        client_id: clientId,
        device_code: deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code"
      })
    });
    const data = await res.json();

    if (data.access_token) {
      return {
        status: "complete",
        token: data.access_token,
        tokenType: data.token_type || "bearer",
        scope: data.scope || ""
      };
    }

    if (data.error === "authorization_pending") {
      return { status: "pending" };
    }
    if (data.error === "slow_down") {
      return {
        status: "slow_down",
        interval: Number(data.interval || 10)
      };
    }

    return {
      status: "error",
      error: data.error || "oauth_failed",
      errorDescription: data.error_description || "Authorization failed or expired."
    };
  }
}
