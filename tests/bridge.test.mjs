import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const __dirname = dirname(fileURLToPath(import.meta.url));
const bridgeSource = readFileSync(
  resolve(__dirname, "../extension/src/content/bridge.js"),
  "utf8"
);

function createMockElement(tagName = "div") {
  const el = {
    tagName: tagName.toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    style: { cssText: "" },
    children: [],
    attributes: {},
    shadowRoot: null,
    _listeners: {},
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    getAttribute(k) {
      return this.attributes[k] ?? null;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    append(...nodes) {
      for (const n of nodes) this.children.push(n);
    },
    attachShadow() {
      const root = {
        _innerHTML: "",
        children: [],
        set innerHTML(v) {
          this._innerHTML = v;
          if (v === "") this.children = [];
        },
        get innerHTML() {
          return this._innerHTML;
        },
        append(...nodes) {
          this.children.push(...nodes);
        }
      };
      this.shadowRoot = root;
      return root;
    },
    addEventListener(type, fn) {
      this._listeners[type] = this._listeners[type] || [];
      this._listeners[type].push(fn);
    },
    closest() {
      return null;
    }
  };
  return el;
}

test("bridge enriches accepted submission via LeetCode GraphQL and renders Shadow DOM toast", async () => {
  const windowListeners = {};
  const runtimeCalls = [];
  const elementsById = new Map();
  const body = createMockElement("body");

  const mockDocument = {
    readyState: "complete",
    cookie: "csrftoken=csrf_abc;",
    body,
    documentElement: body,
    createElement(tag) {
      return createMockElement(tag);
    },
    getElementById(id) {
      return elementsById.get(id) || null;
    },
    querySelector() {
      return null;
    },
    addEventListener() {}
  };

  // Track element registration by id on appendChild
  const origAppendChild = body.appendChild.bind(body);
  body.appendChild = (child) => {
    if (child.id) elementsById.set(child.id, child);
    return origAppendChild(child);
  };

  const runtimeMessageListeners = [];
  const sandbox = {
    Element: function MockElement() {},
    MutationObserver: class {
      observe() {}
    },
    setTimeout,
    clearTimeout,
    console,
    document: mockDocument,
    chrome: {
      runtime: {
        onMessage: {
          addListener(fn) {
            runtimeMessageListeners.push(fn);
          }
        },
        async sendMessage(msg) {
          runtimeCalls.push(msg);
          return {
            status: "NEEDS_PERMISSION",
            solutionPath: "0001-two-sum/two-sum.py",
            targetSummary: "alice/leetcode (main)"
          };
        }
      }
    },
    async fetch(url, init) {
      assert.equal(url, "https://leetcode.com/graphql");
      assert.equal(init.headers["x-csrftoken"], "csrf_abc");
      const req = JSON.parse(init.body);
      if (req.operationName === "submissionList") {
        return {
          ok: true,
          async json() {
            return {
              data: {
                submissionList: {
                  submissions: [
                    { id: "777001", statusDisplay: "Compile Error", timestamp: "1700000100" },
                    { id: "777000", statusDisplay: "Accepted", timestamp: "1700000000" }
                  ]
                }
              }
            };
          }
        };
      }
      if (req.operationName === "submissionDetails") {
        return {
          ok: true,
          async json() {
            return {
              data: {
                submissionDetails: {
                  code: "class Solution:\n    pass",
                  runtimeDisplay: "38 ms",
                  runtimePercentile: 92.4,
                  memoryDisplay: "16.5 MB",
                  memoryPercentile: 75.1,
                  statusCode: 10,
                  timestamp: Math.floor(Date.now() / 1000),
                  lang: { name: "python3", verboseName: "Python3" },
                  question: {
                    questionId: "1",
                    title: "Two Sum",
                    titleSlug: "two-sum",
                    difficulty: "Easy"
                  }
                }
              }
            };
          }
        };
      }
      return {
        ok: true,
        async json() {
          return {
            data: {
              question: {
                questionId: "1",
                questionFrontendId: "1",
                title: "Two Sum",
                titleSlug: "two-sum",
                difficulty: "Easy",
                content: "<p>Solve Two Sum</p>",
                topicTags: [{ name: "Array", slug: "array" }]
              }
            }
          };
        }
      };
    },
    location: {
      origin: "https://leetcode.com",
      pathname: "/problems/two-sum/"
    },
    addEventListener(type, fn) {
      windowListeners[type] = windowListeners[type] || [];
      windowListeners[type].push(fn);
    }
  };
  vm.createContext(sandbox);
  const vmGlobal = vm.runInContext("this", sandbox);
  sandbox.window = vmGlobal;
  vm.runInContext(bridgeSource, sandbox);

  const msgListeners = windowListeners.message || [];
  assert.equal(msgListeners.length, 1);

  // Dispatch intercepted submission accepted event
  msgListeners[0]({
    source: vmGlobal,
    data: {
      source: "leetcommit-interceptor",
      type: "LEETCODE_SUBMISSION_ACCEPTED",
      payload: {
        submissionId: "99112233",
        slugFromUrl: "two-sum",
        origin: "https://leetcode.com"
      }
    }
  });

  await new Promise((r) => setTimeout(r, 30));

  const host = elementsById.get("leetcommit-shadow-host");
  assert.equal(
    runtimeCalls.length,
    1,
    `Expected 1 runtime call; host shadow=${JSON.stringify(host?.shadowRoot?.children)}`
  );
  assert.equal(runtimeCalls[0].type, "SUBMISSION_ACCEPTED");
  assert.equal(runtimeCalls[0].submission.problemId, "1");
  assert.equal(runtimeCalls[0].submission.title, "Two Sum");
  assert.equal(runtimeCalls[0].submission.lang, "python3");
  assert.deepEqual(runtimeCalls[0].submission.topicTags, ["Array"]);
  assert.equal(runtimeCalls[0].submission.contentHtml, undefined);

  assert.ok(host?.shadowRoot, "Expected Shadow DOM toast host to be created");
  assert.equal(host.shadowRoot.children.length, 2); // <style> + .card
  const card = host.shadowRoot.children[1];
  const serialized = JSON.stringify(card);
  assert.match(serialized, /Accepted! Commit to GitHub\?/);
  assert.match(serialized, /Always Auto-Commit/);

  // Simulate clicking "Always Auto-Commit" button on the Shadow DOM prompt card
  const actionsDiv = card.children.find((c) => c.className === "actions");
  assert.ok(actionsDiv, "Expected actions container in toast card");
  const autoCommitBtn = actionsDiv.children.find((b) => b.textContent === "Always Auto-Commit");
  assert.ok(autoCommitBtn, "Expected Always Auto-Commit button");

  const origSendMessage = sandbox.chrome.runtime.sendMessage;
  sandbox.chrome.runtime.sendMessage = async (msg) => {
    runtimeCalls.push(msg);
    return {
      status: "COMMITTED",
      repoFullName: "alice/leetcode",
      solutionPath: "0001-two-sum/two-sum.py",
      commitUrl: "https://github.com/alice/leetcode/commit/abc123"
    };
  };

  await autoCommitBtn._listeners.click[0]();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(runtimeCalls.at(-1).type, "APPROVE_PENDING_COMMIT");
  assert.equal(runtimeCalls.at(-1).enableAutoCommit, true);
  assert.match(JSON.stringify(host.shadowRoot.children[1]), /Committed to GitHub!/);

  sandbox.chrome.runtime.sendMessage = origSendMessage;

  // Verify SCAN_LATEST_ACCEPTED finds latest Accepted submission via submissionList and passes allowResync
  assert.equal(runtimeMessageListeners.length, 1);
  const scanResponse = await new Promise((resolve) => {
    const keepOpen = runtimeMessageListeners[0](
      { type: "SCAN_LATEST_ACCEPTED" },
      {},
      resolve
    );
    assert.equal(keepOpen, true);
  });

  assert.equal(scanResponse.ok, true);
  assert.equal(scanResponse.submissionId, "777000");
  assert.equal(runtimeCalls.at(-1).type, "SUBMISSION_ACCEPTED");
  assert.equal(runtimeCalls.at(-1).allowResync, true);
  assert.equal(runtimeCalls.at(-1).submission.submissionId, "777000");

  // Verify clicking anywhere on the toast card opens the extension dashboard window
  const updatedCard = host.shadowRoot.children[1];
  await updatedCard._listeners.click[0]();
  assert.equal(runtimeCalls.at(-1).type, "OPEN_CONNECT_WINDOW");
});

test("bridge ignores forged postMessage origin/graphqlDetails and rejects non-Accepted server status", async () => {
  const windowListeners = {};
  const runtimeCalls = [];
  const elementsById = new Map();
  const body = createMockElement("body");
  const origAppend = body.appendChild.bind(body);
  body.appendChild = (child) => {
    if (child.id) elementsById.set(child.id, child);
    return origAppend(child);
  };

  const fetchedUrls = [];
  const sandbox = {
    Element: function MockElement() {},
    MutationObserver: class {
      observe() {}
    },
    setTimeout,
    clearTimeout,
    console,
    document: {
      readyState: "complete",
      cookie: "csrftoken=csrf_abc;",
      body,
      documentElement: body,
      createElement: (tag) => createMockElement(tag),
      getElementById: (id) => elementsById.get(id) || null,
      querySelector: () => null,
      addEventListener() {}
    },
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        async sendMessage(msg) {
          runtimeCalls.push(msg);
          return { status: "COMMITTED" };
        }
      }
    },
    async fetch(url) {
      fetchedUrls.push(url);
      return {
        ok: true,
        async json() {
          return {
            data: {
              submissionDetails: {
                code: "spoofed",
                statusCode: 11, // Wrong Answer on authoritative server!
                question: { titleSlug: "two-sum" }
              }
            }
          };
        }
      };
    },
    location: {
      origin: "https://leetcode.com",
      pathname: "/problems/two-sum/"
    },
    addEventListener(type, fn) {
      windowListeners[type] = windowListeners[type] || [];
      windowListeners[type].push(fn);
    }
  };

  vm.createContext(sandbox);
  const vmGlobal = vm.runInContext("this", sandbox);
  sandbox.window = vmGlobal;
  vm.runInContext(bridgeSource, sandbox);

  // Forged event tries to override origin to evil.com and fake graphqlDetails
  windowListeners.message[0]({
    source: vmGlobal,
    data: {
      source: "leetcommit-interceptor",
      type: "LEETCODE_SUBMISSION_ACCEPTED",
      payload: {
        submissionId: "999001",
        origin: "https://evil.example.com",
        graphqlDetails: { statusCode: 10, code: "malicious" }
      }
    }
  });

  await new Promise((r) => setTimeout(r, 25));

  // Must always query leetcode.com (not evil.example.com) and reject statusCode !== 10
  assert.deepEqual(fetchedUrls, ["https://leetcode.com/graphql"]);
  assert.equal(runtimeCalls.length, 0);
  const host = elementsById.get("leetcommit-shadow-host");
  assert.match(JSON.stringify(host.shadowRoot.children[1]), /not Accepted/);
});
