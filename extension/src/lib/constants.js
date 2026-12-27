export const GITHUB_API_BASE = "https://api.github.com";
export const GITHUB_WEB_BASE = "https://github.com";
export const GITHUB_API_VERSION = "2022-11-28";

export const COMMIT_MODES = {
  AUTO: "auto",
  ASK: "ask",
  DISABLED: "disabled"
};

export const FOLDER_STRATEGIES = {
  PROBLEM_FOLDER: "problem-folder",
  DIFFICULTY_FOLDER: "difficulty-folder",
  LANGUAGE_FOLDER: "language-folder",
  FLAT: "flat",
  CUSTOM: "custom"
};

export const DEFAULT_PREFERENCES = {
  commitMode: COMMIT_MODES.ASK,
  folderStrategy: FOLDER_STRATEGIES.PROBLEM_FOLDER,
  customFolderTemplate: "solutions/{difficulty}",
  customFileTemplate: "{paddedId}-{slug}.{ext}",
  customPathTemplate: "solutions/{difficulty}/{paddedId}-{slug}.{ext}",
  includeReadme: true,
  skipIfUnchanged: true,
  commitMessageTemplate: "feat({slug}): solve {id}. {title} [{lang}]"
};

export const DEFAULT_STATE = {
  auth: null, // { method: "pat" | "device_oauth", token, user: { login, name, avatarUrl, htmlUrl } }
  repo: null, // { owner, name, fullName, branch, private }
  preferences: { ...DEFAULT_PREFERENCES },
  deviceFlow: null, // { clientId, deviceCode, userCode, verificationUri, expiresAt, interval }
  pendingSubmission: null, // Most recent awaiting user connection or permission
  leetcodeStats: null, // { username, total, easy, medium, hard, updatedAt }
  syncHistory: [], // Array of sync records (newest first)
  syncedSubmissionIds: [] // Recent submission IDs already synced
};

export const LANGUAGE_EXTENSIONS = {
  cpp: "cpp",
  "c++": "cpp",
  java: "java",
  python: "py",
  python3: "py",
  pythondata: "py",
  c: "c",
  csharp: "cs",
  "c#": "cs",
  javascript: "js",
  typescript: "ts",
  php: "php",
  swift: "swift",
  kotlin: "kt",
  dart: "dart",
  golang: "go",
  go: "go",
  ruby: "rb",
  scala: "scala",
  rust: "rs",
  racket: "rkt",
  erlang: "erl",
  elixir: "ex",
  mysql: "sql",
  mssql: "sql",
  oraclesql: "sql",
  postgresql: "sql",
  bash: "sh",
  shell: "sh"
};
