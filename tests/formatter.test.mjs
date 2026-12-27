import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCommitFiles,
  buildProblemReadme,
  buildTargetPaths,
  formatCommitMessage,
  formatProblemId,
  getLanguageExtension
} from "../extension/src/lib/formatter.js";
import { FOLDER_STRATEGIES } from "../extension/src/lib/constants.js";

test("getLanguageExtension maps LeetCode languages accurately", () => {
  assert.equal(getLanguageExtension("python3"), "py");
  assert.equal(getLanguageExtension("cpp"), "cpp");
  assert.equal(getLanguageExtension("javascript"), "js");
  assert.equal(getLanguageExtension("typescript"), "ts");
  assert.equal(getLanguageExtension("golang"), "go");
  assert.equal(getLanguageExtension("csharp"), "cs");
  assert.equal(getLanguageExtension("mysql"), "sql");
  assert.equal(getLanguageExtension("unknown_lang"), "unknownlang");
});

test("formatProblemId pads numeric IDs and sanitizes non-numeric IDs", () => {
  assert.equal(formatProblemId("1"), "0001");
  assert.equal(formatProblemId("42"), "0042");
  assert.equal(formatProblemId("1234"), "1234");
  assert.equal(formatProblemId("LCR 122"), "lcr-122");
  assert.equal(formatProblemId(""), "0000");
});

test("buildTargetPaths supports all folder organization strategies", () => {
  const submission = {
    problemId: "1",
    title: "Two Sum",
    titleSlug: "two-sum",
    difficulty: "Easy",
    lang: "python3"
  };

  assert.deepEqual(
    buildTargetPaths(submission, { folderStrategy: FOLDER_STRATEGIES.PROBLEM_FOLDER }),
    { solutionPath: "0001-two-sum/two-sum.py", readmePath: "0001-two-sum/README.md" }
  );
  assert.deepEqual(
    buildTargetPaths(submission, { folderStrategy: FOLDER_STRATEGIES.DIFFICULTY_FOLDER }),
    { solutionPath: "Easy/0001-two-sum/two-sum.py", readmePath: "Easy/0001-two-sum/README.md" }
  );
  assert.deepEqual(
    buildTargetPaths(submission, { folderStrategy: FOLDER_STRATEGIES.LANGUAGE_FOLDER }),
    { solutionPath: "python3/0001-two-sum/two-sum.py", readmePath: "python3/0001-two-sum/README.md" }
  );
  assert.deepEqual(
    buildTargetPaths(submission, { folderStrategy: FOLDER_STRATEGIES.FLAT }),
    { solutionPath: "0001-two-sum.py", readmePath: "0001-two-sum.md" }
  );
});

test("buildTargetPaths supports custom folder-only and full file templates safely", () => {
  const submission = {
    problemId: "2262",
    title: "Total Appeal of A String",
    titleSlug: "total-appeal-of-a-string",
    difficulty: "Hard",
    lang: "cpp",
    topicTags: ["Hash Table", "String"],
    timestamp: 1798048279
  };

  // Full custom file template with problem-scoped folder
  assert.deepEqual(
    buildTargetPaths(submission, {
      folderStrategy: FOLDER_STRATEGIES.CUSTOM,
      customPathTemplate: "dsa/{difficulty}/{topic}/{paddedId}-{slug}/Solution.{ext}"
    }),
    {
      solutionPath: "dsa/Hard/hash-table/2262-total-appeal-of-a-string/Solution.cpp",
      readmePath: "dsa/Hard/hash-table/2262-total-appeal-of-a-string/README.md"
    }
  );

  // Folder-only template (appends problem folder + file automatically)
  assert.deepEqual(
    buildTargetPaths(submission, {
      folderStrategy: FOLDER_STRATEGIES.CUSTOM,
      customPathTemplate: "practice\\{lang}"
    }),
    {
      solutionPath: "practice/cpp/2262-total-appeal-of-a-string/total-appeal-of-a-string.cpp",
      readmePath: "practice/cpp/2262-total-appeal-of-a-string/README.md"
    }
  );

  // Shared directory without problem folder uses unique .md filename and strips traversal
  assert.deepEqual(
    buildTargetPaths(submission, {
      folderStrategy: FOLDER_STRATEGIES.CUSTOM,
      customPathTemplate: "../{difficulty}/{slug}.{ext}"
    }),
    {
      solutionPath: "Hard/total-appeal-of-a-string.cpp",
      readmePath: "Hard/total-appeal-of-a-string.md"
    }
  );
});

test("buildTargetPaths supports split customFolderTemplate and customFileTemplate", () => {
  const submission = {
    problemId: "1",
    title: "Two Sum",
    titleSlug: "two-sum",
    difficulty: "Easy",
    lang: "java"
  };

  // Custom folder + custom file name without extension
  assert.deepEqual(
    buildTargetPaths(submission, {
      folderStrategy: FOLDER_STRATEGIES.CUSTOM,
      customFolderTemplate: "my-java/{difficulty}",
      customFileTemplate: "two-for-sum"
    }),
    {
      solutionPath: "my-java/Easy/two-for-sum.java",
      readmePath: "my-java/Easy/two-for-sum.md"
    }
  );

  // Blank folder + custom filename
  assert.deepEqual(
    buildTargetPaths(submission, {
      folderStrategy: FOLDER_STRATEGIES.CUSTOM,
      customFolderTemplate: "",
      customFileTemplate: "two-for-sum.java"
    }),
    {
      solutionPath: "two-for-sum.java",
      readmePath: "two-for-sum.md"
    }
  );

  // Custom folder + blank filename defaults cleanly
  assert.deepEqual(
    buildTargetPaths(submission, {
      folderStrategy: FOLDER_STRATEGIES.CUSTOM,
      customFolderTemplate: "dsa/arrays",
      customFileTemplate: ""
    }),
    {
      solutionPath: "dsa/arrays/0001-two-sum.java",
      readmePath: "dsa/arrays/0001-two-sum.md"
    }
  );
});

test("formatCommitMessage interpolates placeholders cleanly", () => {
  const msg = formatCommitMessage(
    {
      problemId: "1",
      title: "Two Sum",
      titleSlug: "two-sum",
      difficulty: "Easy",
      lang: "python3",
      langVerbose: "Python3",
      runtime: "42 ms",
      memory: "16.8 MB"
    },
    "feat({slug}): solve {paddedId} {title} [{lang}] ({runtime}, {memory})"
  );
  assert.equal(msg, "feat(two-sum): solve 0001 Two Sum [Python3] (42 ms, 16.8 MB)");
});

test("buildCommitFiles generates metadata-only README without copyrighted problem descriptions", () => {
  const submission = {
    problemId: "1",
    title: "Two Sum",
    titleSlug: "two-sum",
    difficulty: "Easy",
    topicTags: ["Array", "Hash Table"],
    code: "class Solution:\n    pass",
    lang: "python3",
    langVerbose: "Python3",
    runtime: "42 ms",
    runtimePercentile: 95.12,
    memory: "16.5 MB",
    memoryPercentile: 80.5,
    problemUrl: "https://leetcode.com/problems/two-sum/",
    submissionUrl: "https://leetcode.com/problems/two-sum/submissions/12345/",
    contentHtml: "<p>Copyrighted problem description text should not appear.</p>"
  };

  const { files } = buildCommitFiles(submission, { includeReadme: true });
  assert.equal(files.length, 2);
  assert.equal(files[0].path, "0001-two-sum/two-sum.py");
  assert.equal(files[0].content, "class Solution:\n    pass\n");
  assert.equal(files[1].path, "0001-two-sum/README.md");
  assert.match(files[1].content, /# \[1\. Two Sum\]/);
  assert.match(files[1].content, /95\.12%/);
  assert.match(files[1].content, /`Array` `Hash Table`/);
  assert.doesNotMatch(files[1].content, /Copyrighted problem description text/);

  const readmeOnlyOff = buildCommitFiles(submission, { includeReadme: false });
  assert.equal(readmeOnlyOff.files.length, 1);

  const readme = buildProblemReadme(submission);
  assert.match(readme, /https:\/\/leetcode\.com\/problems\/two-sum\//);
  assert.doesNotMatch(readme, /Copyrighted problem description text/);
});
