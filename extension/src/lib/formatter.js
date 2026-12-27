import {
  DEFAULT_PREFERENCES,
  FOLDER_STRATEGIES,
  LANGUAGE_EXTENSIONS
} from "./constants.js";

export function getLanguageExtension(lang) {
  const key = String(lang || "")
    .trim()
    .toLowerCase();
  if (LANGUAGE_EXTENSIONS[key]) {
    return LANGUAGE_EXTENSIONS[key];
  }
  const cleaned = key.replace(/[^a-z0-9]/g, "");
  return cleaned || "txt";
}

export function sanitizePathSegment(value, fallback = "item") {
  const cleaned = String(value || "")
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || fallback;
}

export function formatProblemId(problemId) {
  const raw = String(problemId || "").trim();
  if (!raw) return "0000";
  if (/^\d+$/.test(raw)) {
    return raw.padStart(4, "0");
  }
  return sanitizePathSegment(raw, "0000").toLowerCase();
}

export function normalizeDifficulty(difficulty) {
  const raw = String(difficulty || "Medium").trim().toLowerCase();
  if (raw === "easy") return "Easy";
  if (raw === "hard") return "Hard";
  return "Medium";
}

function buildTokenMap(submission) {
  const paddedId = formatProblemId(submission.problemId);
  const slug = sanitizePathSegment(
    submission.titleSlug || submission.title,
    "solution"
  ).toLowerCase();
  const ext = getLanguageExtension(submission.lang);
  const difficulty = normalizeDifficulty(submission.difficulty);
  const langSlug = sanitizePathSegment(
    submission.lang || "code",
    "code"
  ).toLowerCase();
  const langVerbose = sanitizePathSegment(
    submission.langVerbose || submission.lang || "code",
    "code"
  );
  const title = sanitizePathSegment(submission.title || slug, slug);
  const firstTopic =
    Array.isArray(submission.topicTags) && submission.topicTags[0]
      ? sanitizePathSegment(submission.topicTags[0], "general").toLowerCase()
      : "general";

  const dateObj = new Date(
    Number(submission.timestamp || Math.floor(Date.now() / 1000)) * 1000
  );
  const year = String(dateObj.getUTCFullYear());
  const month = String(dateObj.getUTCMonth() + 1).padStart(2, "0");

  return {
    tokens: {
      id: String(submission.problemId || submission.submissionId || "0"),
      paddedId,
      slug,
      title,
      difficulty,
      lang: langSlug,
      langSlug,
      langVerbose,
      topic: firstTopic,
      ext,
      year,
      month
    },
    paddedId,
    slug,
    ext
  };
}

function interpolateTokens(template, tokens) {
  return String(template || "").replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key) =>
    key in tokens ? tokens[key] : ""
  );
}

function cleanPathSegments(rawPath) {
  return String(rawPath || "")
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s && s !== "." && s !== "..")
    .map((seg) => sanitizePathSegment(seg, ""))
    .filter(Boolean);
}

export function buildCustomPaths(submission, folderOrOptions, legacyCustomTemplate = null) {
  const { tokens, paddedId, slug, ext } = buildTokenMap(submission);

  // Support both object ({ customFolderTemplate, customFileTemplate, customPathTemplate })
  // and legacy string customPathTemplate argument
  let rawFolder = "";
  let rawFile = "";

  if (typeof folderOrOptions === "object" && folderOrOptions !== null) {
    const hasSplit =
      "customFolderTemplate" in folderOrOptions ||
      "customFileTemplate" in folderOrOptions;
    if (hasSplit) {
      rawFolder = String(folderOrOptions.customFolderTemplate ?? "").trim();
      rawFile = String(folderOrOptions.customFileTemplate ?? "").trim();
    } else {
      return buildCustomPaths(submission, folderOrOptions.customPathTemplate);
    }
  } else {
    const rawTemplate = String(
      folderOrOptions || legacyCustomTemplate || DEFAULT_PREFERENCES.customPathTemplate
    )
      .trim()
      .replace(/\\/g, "/");

    const lastSeg = rawTemplate.split("/").filter(Boolean).pop() || "";
    const endsWithSlash = rawTemplate.endsWith("/");
    const looksLikeFile =
      !endsWithSlash &&
      (rawTemplate.includes("{ext}") || /\.[a-zA-Z0-9]{1,8}$/.test(lastSeg));

    if (!looksLikeFile) {
      const problemInDir =
        rawTemplate.includes("{slug}") ||
        rawTemplate.includes("{id}") ||
        rawTemplate.includes("{paddedId}") ||
        rawTemplate.includes("{title}");
      const dirSegs = cleanPathSegments(interpolateTokens(rawTemplate, tokens));
      const finalDirSegs =
        dirSegs.length === 0
          ? [`${paddedId}-${slug}`]
          : problemInDir
            ? dirSegs
            : [...dirSegs, `${paddedId}-${slug}`];
      const dir = finalDirSegs.join("/");
      return {
        solutionPath: `${dir}/${slug}.${ext}`,
        readmePath: `${dir}/README.md`
      };
    }

    const parts = rawTemplate.split("/");
    rawFile = parts.pop() || "";
    rawFolder = parts.join("/");
  }

  const folderSegments = cleanPathSegments(interpolateTokens(rawFolder, tokens));
  const rawFileInterp = interpolateTokens(rawFile, tokens).replace(/\\/g, "/");
  const fileParts = cleanPathSegments(rawFileInterp);

  // If user pasted a subfolder inside the filename field (e.g. "sub/my-file"), merge prefix into folder
  let fileName = "";
  if (fileParts.length > 1) {
    folderSegments.push(...fileParts.slice(0, -1));
    fileName = fileParts[fileParts.length - 1];
  } else if (fileParts.length === 1) {
    fileName = fileParts[0];
  }

  if (!fileName) {
    fileName = `${paddedId}-${slug}.${ext}`;
  } else if (!/\.[a-zA-Z0-9]{1,8}$/.test(fileName)) {
    fileName = `${fileName}.${ext}`;
  }

  const dir = folderSegments.join("/");
  const solutionPath = dir ? `${dir}/${fileName}` : fileName;

  const dirIsProblemScoped =
    rawFolder.includes("{slug}") ||
    rawFolder.includes("{id}") ||
    rawFolder.includes("{paddedId}") ||
    rawFolder.includes("{title}");

  const baseName = fileName.replace(/\.[^.]+$/, "") || slug;
  const readmeFile = dirIsProblemScoped ? "README.md" : `${baseName}.md`;
  const readmePath = dir ? `${dir}/${readmeFile}` : readmeFile;

  return { solutionPath, readmePath };
}

export function buildTargetPaths(submission, preferences = DEFAULT_PREFERENCES) {
  const prefs = { ...DEFAULT_PREFERENCES, ...preferences };
  const paddedId = formatProblemId(submission.problemId);
  const slug = sanitizePathSegment(submission.titleSlug || submission.title, "solution").toLowerCase();
  const ext = getLanguageExtension(submission.lang);
  const problemFolder = `${paddedId}-${slug}`;
  const difficulty = normalizeDifficulty(submission.difficulty);
  const langFolder = sanitizePathSegment(submission.lang || "code", "code").toLowerCase();

  if (prefs.folderStrategy === FOLDER_STRATEGIES.CUSTOM) {
    const hasSplit =
      typeof preferences?.customFolderTemplate === "string" ||
      typeof preferences?.customFileTemplate === "string";
    return buildCustomPaths(
      submission,
      hasSplit ? prefs : prefs.customPathTemplate
    );
  }

  let dir = "";
  switch (prefs.folderStrategy) {
    case FOLDER_STRATEGIES.DIFFICULTY_FOLDER:
      dir = `${difficulty}/${problemFolder}`;
      break;
    case FOLDER_STRATEGIES.LANGUAGE_FOLDER:
      dir = `${langFolder}/${problemFolder}`;
      break;
    case FOLDER_STRATEGIES.FLAT:
      return {
        solutionPath: `${problemFolder}.${ext}`,
        readmePath: `${problemFolder}.md`
      };
    case FOLDER_STRATEGIES.PROBLEM_FOLDER:
    default:
      dir = problemFolder;
      break;
  }

  return {
    solutionPath: `${dir}/${slug}.${ext}`,
    readmePath: `${dir}/README.md`
  };
}

export function formatCommitMessage(submission, template = DEFAULT_PREFERENCES.commitMessageTemplate) {
  const tpl = (template || DEFAULT_PREFERENCES.commitMessageTemplate).trim();
  const replacements = {
    id: String(submission.problemId || submission.submissionId || "0"),
    paddedId: formatProblemId(submission.problemId),
    title: String(submission.title || submission.titleSlug || "Solution"),
    slug: String(submission.titleSlug || "solution"),
    difficulty: normalizeDifficulty(submission.difficulty),
    lang: String(submission.langVerbose || submission.lang || "Code"),
    langSlug: String(submission.lang || "code"),
    runtime: String(submission.runtime || "N/A"),
    memory: String(submission.memory || "N/A")
  };

  return tpl.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key) =>
    key in replacements ? replacements[key] : ""
  );
}

function formatPercentile(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}%`;
}

export function buildProblemReadme(submission) {
  const displayId = submission.problemId ? `${submission.problemId}. ` : "";
  const title = submission.title || submission.titleSlug || "Coding Solution";
  const problemUrl =
    submission.problemUrl ||
    `https://leetcode.com/problems/${submission.titleSlug || ""}/`;
  const difficulty = normalizeDifficulty(submission.difficulty);
  const tags =
    Array.isArray(submission.topicTags) && submission.topicTags.length > 0
      ? submission.topicTags.map((t) => `\`${t}\``).join(" ")
      : "—";

  const lines = [
    `# [${displayId}${title}](${problemUrl})`,
    "",
    `**Difficulty:** ${difficulty}  `,
    `**Topics:** ${tags}`,
    "",
    "## Submission Stats",
    "",
    "| Metric | Value | Beats |",
    "| :--- | :--- | :--- |",
    `| Language | ${submission.langVerbose || submission.lang || "—"} | — |`,
    `| Runtime | ${submission.runtime || "—"} | ${formatPercentile(submission.runtimePercentile)} |`,
    `| Memory | ${submission.memory || "—"} | ${formatPercentile(submission.memoryPercentile)} |`
  ];

  if (submission.submissionUrl) {
    lines.push("", `[View Submission](${submission.submissionUrl})`);
  }

  lines.push("");
  return lines.join("\n");
}

export function ensureTrailingNewline(content) {
  const str = String(content ?? "");
  return str.endsWith("\n") ? str : `${str}\n`;
}

export function buildCommitFiles(submission, preferences = DEFAULT_PREFERENCES) {
  const prefs = { ...DEFAULT_PREFERENCES, ...preferences };
  const paths = buildTargetPaths(submission, prefs);

  const files = [
    {
      path: paths.solutionPath,
      content: ensureTrailingNewline(submission.code)
    }
  ];

  if (prefs.includeReadme) {
    files.push({
      path: paths.readmePath,
      content: ensureTrailingNewline(buildProblemReadme(submission))
    });
  }

  return { paths, files };
}
