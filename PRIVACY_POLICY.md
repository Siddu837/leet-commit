# Privacy Policy — LeetCommit Chrome Extension

**Effective Date:** December 27, 2026

LeetCommit is an open-source, unofficial browser extension that syncs your own accepted coding solutions to your chosen GitHub repository with your explicit permission.

## 1. Data Accessed & Processed

LeetCommit accesses only the minimum data needed to sync your solutions:

- **Your Coding Submission (`leetcode.com`, `leetcode.cn`)**: When you submit a solution and it is Accepted, LeetCommit reads your submitted source code, programming language, runtime/memory statistics, problem metadata (frontend ID, title, slug, difficulty, topic tags, and problem URL), and your solved problem counts. LeetCommit **does not** fetch, store, or copy copyrighted problem descriptions.
- **GitHub Credentials & Repository Metadata (`github.com`, `api.github.com`)**: Your GitHub Personal Access Token or OAuth Device Flow access token, GitHub profile metadata (`login`, name, avatar URL), and accessible repositories.

## 2. How Data Is Stored & Transmitted

- **Local-Only Storage**: All settings, GitHub tokens, pending submissions, and sync history remain strictly inside your browser's `chrome.storage.local`.
- **Zero Developer Servers**: LeetCommit operates **no** external backend, analytics service, telemetry tracker, or crash reporting server.
- **Direct API Calls Only**: Data moves solely between your browser and official `leetcode.com` / `leetcode.cn` or `api.github.com` / `github.com` endpoints in direct response to your actions.

## 3. Chrome Web Store Limited Use Compliance

Use of information received from browser APIs adheres to the Chrome Web Store User Data Policy, including Limited Use requirements:

- Data is never sold, rented, or shared with third parties.
- Data is never used for advertising, profiling, or unrelated purposes.

## 4. User Control & Data Deletion

- You control whether commits run automatically (**Auto-commit on Accepted**) or require clicking **Commit Now** (**Ask before every commit**).
- Clicking **Disconnect** deletes your GitHub token and selected repository from `chrome.storage.local`.
- Clicking **Clear History** in Advanced Settings clears local sync records; uninstalling the extension deletes all stored extension data.

## 5. Disclaimer

LeetCommit is an independent open-source tool and is not affiliated with, endorsed by, or sponsored by LeetCode or GitHub.
