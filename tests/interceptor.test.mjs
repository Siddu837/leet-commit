import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const __dirname = dirname(fileURLToPath(import.meta.url));
const interceptorSource = readFileSync(
  resolve(__dirname, "../extension/src/content/interceptor.js"),
  "utf8"
);

function bootInterceptor({ pathname = "/problems/two-sum/" } = {}) {
  const postedMessages = [];
  const fetchHandlers = [];
  const windowListeners = {};

  class MockXHR {
    constructor() {
      this._listeners = {};
      this.status = 200;
      this.responseType = "";
      this._responseText = "";
      this.response = null;
    }
    get responseText() {
      if (this.responseType !== "" && this.responseType !== "text") {
        throw new Error(
          `InvalidStateError: Failed to read 'responseText' when responseType is '${this.responseType}'`
        );
      }
      return this._responseText;
    }
    set responseText(v) {
      this._responseText = v;
    }
    addEventListener(type, fn) {
      this._listeners[type] = this._listeners[type] || [];
      this._listeners[type].push(fn);
    }
    open() {}
    send() {
      for (const fn of this._listeners.load || []) {
        fn();
      }
    }
  }

  const sandboxWindow = {
    location: {
      origin: "https://leetcode.com",
      pathname
    },
    addEventListener(type, fn) {
      windowListeners[type] = windowListeners[type] || [];
      windowListeners[type].push(fn);
    },
    postMessage(msg) {
      postedMessages.push(msg);
    },
    async fetch(url, init) {
      const handler = fetchHandlers.shift();
      if (!handler) throw new Error(`No mock fetch handler for ${url}`);
      const resBody = await handler(url, init);
      return {
        clone() {
          return {
            async json() {
              return resBody;
            }
          };
        }
      };
    },
    XMLHttpRequest: MockXHR
  };

  vm.createContext(sandboxWindow);
  const vmGlobal = vm.runInContext("this", sandboxWindow);
  sandboxWindow.window = vmGlobal;
  vm.runInContext(interceptorSource, sandboxWindow);

  return {
    window: sandboxWindow,
    vmGlobal,
    windowListeners,
    postedMessages,
    queueFetch(handler) {
      fetchHandlers.push(handler);
    }
  };
}

test("interceptor detects real Submit + Accepted check and ignores Run test cases & Wrong Answer", async () => {
  const ctx = bootInterceptor();

  // 1. Run button (/interpret_solution/ + runcode_.../check/) MUST BE IGNORED
  ctx.queueFetch(async () => ({ interpret_id: "runcode_170000_xyz" }));
  await ctx.window.fetch("https://leetcode.com/problems/two-sum/interpret_solution/", {
    method: "POST",
    body: JSON.stringify({ typed_code: "print(1)", lang: "python3" })
  });

  ctx.queueFetch(async () => ({
    state: "SUCCESS",
    status_code: 10,
    status_msg: "Accepted"
  }));
  await ctx.window.fetch("https://leetcode.com/submissions/detail/runcode_170000_xyz/check/");

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ctx.postedMessages.length, 0);

  // 2. Formal Submit starts
  ctx.queueFetch(async () => ({ submission_id: 777123 }));
  await ctx.window.fetch("https://leetcode.com/problems/two-sum/submit/", {
    method: "POST",
    body: JSON.stringify({ typed_code: "def twoSum(): pass", lang: "python3", question_id: "1" })
  });

  // 3. Wrong Answer check MUST NOT trigger accepted
  ctx.queueFetch(async () => ({
    state: "SUCCESS",
    status_code: 11,
    status_msg: "Wrong Answer"
  }));
  await ctx.window.fetch("https://leetcode.com/submissions/detail/777123/check/");

  // 4. Accepted check MUST trigger accepted
  ctx.queueFetch(async () => ({
    state: "SUCCESS",
    status_code: 10,
    status_msg: "Accepted",
    status_runtime: "40 ms",
    status_memory: "16.4 MB"
  }));
  await ctx.window.fetch("https://leetcode.com/submissions/detail/777123/check/");

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ctx.postedMessages.length, 2);
  assert.equal(ctx.postedMessages[0].type, "LEETCODE_SUBMIT_STARTED");
  assert.equal(ctx.postedMessages[0].payload.submissionId, "777123");
  assert.equal(ctx.postedMessages[1].type, "LEETCODE_SUBMISSION_ACCEPTED");
  assert.equal(ctx.postedMessages[1].payload.submissionId, "777123");
  assert.equal(ctx.postedMessages[1].payload.isTrackedSubmit, true);
});

test("interceptor ignores historical GraphQL submissionDetails and accepts fresh ones", async () => {
  const ctx = bootInterceptor({ pathname: "/problems/two-sum/submissions/111222/" });
  const nowSec = Math.floor(Date.now() / 1000);

  // Old submission from 10 days ago
  ctx.queueFetch(async () => ({
    data: {
      submissionDetails: {
        statusCode: 10,
        timestamp: nowSec - 864000,
        question: { titleSlug: "two-sum" }
      }
    }
  }));
  await ctx.window.fetch("https://leetcode.com/graphql", { method: "POST" });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ctx.postedMessages.length, 0);

  // Fresh submission within 180s
  ctx.queueFetch(async () => ({
    data: {
      submissionDetails: {
        statusCode: 10,
        timestamp: nowSec - 2,
        question: { titleSlug: "two-sum" }
      }
    }
  }));
  await ctx.window.fetch("https://leetcode.com/graphql", { method: "POST" });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ctx.postedMessages.length, 1);
  assert.equal(ctx.postedMessages[0].type, "LEETCODE_SUBMISSION_ACCEPTED");
  assert.equal(ctx.postedMessages[0].payload.submissionId, "111222");
});

test("interceptor supports XMLHttpRequest submission checks", async () => {
  const ctx = bootInterceptor();
  const xhr = new ctx.window.XMLHttpRequest();
  xhr.responseText = JSON.stringify({
    state: "SUCCESS",
    status_code: 10,
    status_msg: "Accepted"
  });
  xhr.open("GET", "https://leetcode.com/submissions/detail/888999/check/");
  xhr.send();

  assert.equal(ctx.postedMessages.length, 1);
  assert.equal(ctx.postedMessages[0].type, "LEETCODE_SUBMISSION_ACCEPTED");
  assert.equal(ctx.postedMessages[0].payload.submissionId, "888999");
});

test("interceptor recovers submissionId from GraphQL variables on daily-question URLs without /submissions/ in path", async () => {
  const ctx = bootInterceptor({
    pathname: "/problems/total-appeal-of-a-string/"
  });
  const nowSec = Math.floor(Date.now() / 1000);

  ctx.queueFetch(async () => ({
    data: {
      submissionDetails: {
        statusCode: 10,
        timestamp: nowSec - 1,
        question: { titleSlug: "total-appeal-of-a-string" }
      }
    }
  }));

  await ctx.window.fetch("https://leetcode.com/graphql", {
    method: "POST",
    body: JSON.stringify({
      operationName: "submissionDetails",
      variables: { submissionId: 55443322 }
    })
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(ctx.postedMessages.length, 1);
  assert.equal(ctx.postedMessages[0].type, "LEETCODE_SUBMISSION_ACCEPTED");
  assert.equal(ctx.postedMessages[0].payload.submissionId, "55443322");
  assert.equal(ctx.postedMessages[0].payload.slugFromUrl, "total-appeal-of-a-string");
});

test("interceptor responds with Monaco editor fallback code when requested by bridge", () => {
  const ctx = bootInterceptor();
  ctx.window.monaco = {
    editor: {
      getEditors: () => [
        {
          getValue: () => "class Solution { public: long long appealSum(string s) { return 0; } };",
          getModel: () => ({ getLanguageId: () => "cpp" })
        }
      ]
    }
  };

  ctx.windowListeners.message[0]({
    source: ctx.vmGlobal,
    data: {
      source: "leetcommit-bridge",
      type: "LEETCODE_REQUEST_EDITOR_CODE",
      requestId: "req-1"
    }
  });

  assert.equal(ctx.postedMessages.length, 1);
  assert.equal(ctx.postedMessages[0].type, "LEETCODE_EDITOR_CODE_RESPONSE");
  assert.equal(ctx.postedMessages[0].payload.lang, "cpp");
  assert.match(ctx.postedMessages[0].payload.code, /appealSum/);
});

test("interceptor safely ignores blob XHR responses and supports json responseType without InvalidStateError", () => {
  const ctx = bootInterceptor();

  // Blob responseType whose responseText getter throws InvalidStateError
  const blobXhr = new ctx.window.XMLHttpRequest();
  blobXhr.responseType = "blob";
  blobXhr.open("POST", "https://leetcode.com/graphql");
  blobXhr.send("{}");
  assert.equal(ctx.postedMessages.length, 0);

  // JSON responseType reads xhr.response directly without touching responseText
  const jsonXhr = new ctx.window.XMLHttpRequest();
  jsonXhr.responseType = "json";
  jsonXhr.response = {
    state: "SUCCESS",
    status_code: 10,
    status_msg: "Accepted"
  };
  jsonXhr.open("GET", "https://leetcode.com/submissions/detail/334455/check/");
  jsonXhr.send();

  assert.equal(ctx.postedMessages.length, 1);
  assert.equal(ctx.postedMessages[0].type, "LEETCODE_SUBMISSION_ACCEPTED");
  assert.equal(ctx.postedMessages[0].payload.submissionId, "334455");
});

test("interceptor does not hook fetch or XHR on /accounts/ auth pages", () => {
  const ctx = bootInterceptor({ pathname: "/accounts/social/signup/" });
  assert.equal(ctx.vmGlobal.__leetCommitInterceptorInstalled, undefined);
});
