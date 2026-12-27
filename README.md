# LeetCommit — Sync Tool for LeetCode & GitHub

An **unofficial, open-source Manifest V3 Chrome & Edge extension** that detects your accepted coding submissions on LeetCode and commits your own solution code + metadata summary to your chosen GitHub repository—only with your explicit permission.

> **Disclaimer:** LeetCommit is an independent open-source project and is **not** affiliated with, endorsed by, or sponsored by LeetCode or GitHub.

---

## Why Use LeetCommit? (Key Benefits)

- **Zero Manual Copy-Pasting**: Automatically captures your accepted code, programming language, runtime/memory percentiles, and problem metadata directly from the browser after a successful **Submit** (ignoring test-only `Run` checks and failed compilations/wrong answers).
- **You Stay in Control (Permission-First)**:
  - **Ask before every commit** *(default)*: Displays an interactive card right on LeetCode (`Commit Now`, `Commit & Auto-Sync`, `Skip`).
  - **Auto-commit on Accepted**: Once explicitly enabled, pushes newly accepted solutions automatically.
  - **Connect After Solving**: If you get an Accepted verdict before linking GitHub, LeetCommit caches it locally and lets you connect and commit right away.
- **Clean, Atomic Git Commits**: Uses GitHub's low-level **Git Data API** (`blobs -> trees -> commits -> refs`) to push both your solution file and metadata `README.md` in a single clean commit, automatically initializes empty repositories, and skips redundant commits when your code hasn't changed.
- **Custom Folder & Filename Templates**: Organize files by problem folder, difficulty, language, flat root, or your own custom folder/filename pattern (with live preview and token interpolation like `{difficulty}`, `{topic}`, `{paddedId}`, `{slug}`, `{ext}`).
- **Solved Mastery Dashboard**: Tracks Easy / Medium / Hard solved counts with a proportional mastery bar inside the extension workbench—clickable right from the in-page LeetCode notification card.
- **100% Local & Serverless**: Zero developer backend, zero tracking, zero ads—your tokens and code never leave your browser except to talk directly to LeetCode and GitHub.

---

## How It Works

1. **Solve & Submit on LeetCode**: Write and submit your solution as usual. LeetCommit only triggers when a formal **Submit** passes with **Accepted** (sample `Run` tests and failed attempts are ignored).
2. **Grant Permission**: In **Ask before every commit** mode, approve from the in-page toast or extension dashboard; in **Auto-commit on Accepted** mode, syncing runs automatically.
3. **Commit to GitHub**: Your solution code and metadata `README.md` are committed to your selected repository, branch, and folder layout.

---

## Installation (100% Free)

### Option A: Load Unpacked in Chrome / Brave / Edge / Arc
1. Download the latest release ZIP from **GitHub Releases** (or clone this repository).
2. Unzip it so you have the `extension/` folder containing `manifest.json`.
3. Open `chrome://extensions` (or `edge://extensions`).
4. Turn on **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the `extension` folder.
6. Pin **LeetCommit** to your browser toolbar.

---

## How to Use & Authorize GitHub

### Step 1: Connect Your GitHub Account (Choose One)

1. **Fine-Grained Personal Access Token *(Recommended — Least Privilege)***
   - Click **Fine-Grained (Recommended)** in the popup.
   - Give the token an expiration, set **Repository access** to **Only select repositories** (pick just your DSA/solutions repo), and set **Permissions -> Repository permissions -> Contents** to **Read and write** (`Metadata` stays Read-only).
   - Paste the `github_pat_...` token into LeetCommit and click **Connect GitHub Account**.

2. **Classic Personal Access Token**
   - Choose **Public Only** (`public_repo` scope) if committing to a public repository, or **Private + Public** (`repo` scope) for private repositories or creating repos via **+ New Repo**.
   - Generate, copy (`ghp_...`), paste, and click **Connect GitHub Account**.

3. **GitHub OAuth Device Flow**
   - Create a GitHub OAuth App under **Settings -> Developer settings -> OAuth Apps** with **Enable Device Flow** checked (no Client Secret required).
   - Switch to **OAuth Device Flow** in the popup, enter the public **Client ID**, choose public or private scope, click **Authorize with GitHub**, and enter the 8-character code on `github.com/login/device`.

### Step 2: Configure Target Repo, Permissions & Folder Structure
1. Select an existing repository (or create one with **+ New Repo**) and click **Save Target**.
2. Choose **Auto-commit on Accepted** or **Ask before every commit**.
3. Pick a **Folder Structure** (or choose **Custom Folder / Path Structure** to specify a custom folder and/or custom filename using tokens like `{id}`, `{paddedId}`, `{slug}`, `{difficulty}`, `{lang}`, `{topic}`, `{ext}`).
4. Solve any problem on `leetcode.com` and click **Submit**. *(You can also click **Sync Current Tab** in the popup anytime after an Accepted solve, or click anywhere on the floating LeetCode card to open the Solved Mastery dashboard and commit prompt.)*

---

## Security, Privacy & Legal Safeguards

### Security Safeguards
- **No Remote Code / No External Servers**: All code runs locally inside your browser; zero telemetry, zero third-party analytics, and zero backend servers receive your GitHub token or code.
- **Token Storage & Scope Minimization**: Credentials stay in `chrome.storage.local` (never written to page `localStorage`). Fine-grained single-repo PATs and `public_repo` defaults minimize access scope.
- **Strict Permission Boundaries**: Content scripts running on LeetCode tabs cannot access stored GitHub tokens or invoke account/settings actions.
- **Authoritative Verification**: Accepted submissions are verified directly against LeetCode before committing, preventing spoofed page events.
- **Input & URL Sanitization**: Rejects `..` path traversal, validates repository/branch names, and enforces `https:` allowlists on external links.
- **Auth Route Exclusion**: Does not run on `/accounts/*` login/signup pages.

> **User Security Note:** Like all browser extensions without an external OAuth backend, `chrome.storage.local` stores your token inside your local OS browser profile. Always use a **Fine-Grained PAT scoped to a single repository** with an expiration date, and revoke it immediately on GitHub if your device is compromised.

### Copyright, Terms of Service & Licensing
- **No Copyrighted Problem Scraping**: LeetCommit **does not** fetch, store, or copy LeetCode's copyrighted problem descriptions into your GitHub repository. Generated `README.md` files include only fair factual metadata (problem number/title, link back to LeetCode, difficulty, topic tags, and your own runtime/memory stats) alongside **your own source code**.
- **User-Triggered Only**: LeetCommit passively observes your own browser submissions and never performs bulk scraping, auto-solving, or automated contest actions.
- **MIT License**: Source code is licensed under the **MIT License** ([LICENSE](LICENSE))—free to use, inspect, modify, and distribute with attribution and without warranty.
- **Privacy Policy**: Full data handling disclosures are in [PRIVACY_POLICY.md](PRIVACY_POLICY.md).

---

## Development & Running Tests

Requires **Node.js 20+** (zero external npm dependencies):

```bash
npm test
```

All tests live in [tests/](tests/) using Node's built-in `node:test` runner with mocked `fetch`, `XMLHttpRequest`, DOM, and `chrome.*` APIs.
