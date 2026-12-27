(() => {
  if (window.location?.pathname?.startsWith("/accounts/")) return;
  if (window.__leetCommitBridgeInstalled) return;
  window.__leetCommitBridgeInstalled = true;

  const MESSAGE_SOURCE = "leetcommit-interceptor";
  const BRIDGE_SOURCE = "leetcommit-bridge";
  const HOST_ELEMENT_ID = "leetcommit-shadow-host";
  const ALLOWED_ORIGIN_RE = /^https:\/\/leetcode\.(?:com|cn)$/;

  function isSafeHttpsUrl(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || ""));
      return parsed.protocol === "https:";
    } catch {
      return false;
    }
  }

  const seenSubmissionIds = new Set();
  const submitCacheById = new Map();
  let lastSubmitClickAt = 0;
  let toastDismissTimer = null;

  function getCookie(name) {
    const prefix = `${name}=`;
    const parts = document.cookie ? document.cookie.split(";") : [];
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
    return "";
  }

  function extractProblemSlugFromLocation() {
    const match = window.location.pathname.match(/^\/problems\/([^/?#]+)/);
    return match ? match[1] : null;
  }

  function extractSubmissionIdFromLocation() {
    const match = window.location.pathname.match(/\/submissions\/(\d+)/);
    return match ? match[1] : null;
  }

  function extractSubmissionIdFromDomLinks() {
    const links = document.querySelectorAll('a[href*="/submissions/"]');
    for (const link of links) {
      const href = link.getAttribute("href") || "";
      const match = href.match(/\/submissions\/(?:detail\/)?(\d+)/);
      if (match) return match[1];
    }
    return null;
  }

  async function queryLeetCodeGraphQL(origin, operationName, query, variables) {
    const csrfToken = getCookie("csrftoken");
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json"
    };
    if (csrfToken) {
      headers["x-csrftoken"] = csrfToken;
    }

    const res = await fetch(`${origin}/graphql`, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({ operationName, query, variables })
    });

    if (!res.ok) {
      throw new Error(`LeetCode GraphQL returned HTTP ${res.status}`);
    }
    const json = await res.json();
    if (json?.errors?.length && !json?.data) {
      throw new Error(json.errors[0].message || "LeetCode GraphQL error");
    }
    return json.data || {};
  }

  const SUBMISSION_DETAILS_QUERY = `
    query submissionDetails($submissionId: Int!) {
      submissionDetails(submissionId: $submissionId) {
        code
        runtime
        runtimeDisplay
        runtimePercentile
        memory
        memoryDisplay
        memoryPercentile
        statusCode
        timestamp
        lang {
          name
          verboseName
        }
        question {
          questionId
          title
          titleSlug
          difficulty
        }
      }
    }
  `;

  const QUESTION_DATA_QUERY = `
    query questionData($titleSlug: String!) {
      question(titleSlug: $titleSlug) {
        questionId
        questionFrontendId
        title
        titleSlug
        difficulty
        topicTags {
          name
          slug
        }
      }
    }
  `;

  const SUBMISSION_LIST_QUERY = `
    query submissionList($offset: Int!, $limit: Int!, $questionSlug: String!) {
      submissionList(offset: $offset, limit: $limit, questionSlug: $questionSlug) {
        submissions {
          id
          timestamp
          statusDisplay
          lang
        }
      }
    }
  `;

  function requestMonacoEditorCode(timeoutMs = 350) {
    return new Promise((resolve) => {
      const requestId = `${Date.now()}-${Math.random()}`;
      const timer = setTimeout(() => {
        window.removeEventListener("message", onMessage);
        resolve({ code: "", lang: null });
      }, timeoutMs);

      function onMessage(event) {
        if (event.source !== window || event.data?.source !== MESSAGE_SOURCE) return;
        if (
          event.data?.type === "LEETCODE_EDITOR_CODE_RESPONSE" &&
          event.data?.payload?.requestId === requestId
        ) {
          clearTimeout(timer);
          window.removeEventListener("message", onMessage);
          resolve({
            code: event.data.payload.code || "",
            lang: event.data.payload.lang || null
          });
        }
      }

      window.addEventListener("message", onMessage);
      try {
        window.postMessage(
          {
            source: BRIDGE_SOURCE,
            type: "LEETCODE_REQUEST_EDITOR_CODE",
            requestId
          },
          window.location.origin
        );
      } catch {
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve({ code: "", lang: null });
      }
    });
  }

  function getTitleFallbackFromDom() {
    const selectors = [
      '[data-cy="question-title"]',
      'div.text-title-large a',
      'a[href*="/problems/"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const text = el?.textContent?.trim();
      if (text) return text;
    }
    return null;
  }

  async function findLatestAcceptedSubmissionId(origin, titleSlug, { maxAgeSeconds = null } = {}) {
    if (!titleSlug) return null;
    try {
      const data = await queryLeetCodeGraphQL(
        origin,
        "submissionList",
        SUBMISSION_LIST_QUERY,
        { offset: 0, limit: 10, questionSlug: titleSlug }
      );
      const list = data?.submissionList?.submissions || [];
      const nowSec = Math.floor(Date.now() / 1000);
      for (const item of list) {
        if (item?.statusDisplay !== "Accepted") continue;
        if (maxAgeSeconds !== null) {
          const ts = Number(item.timestamp || 0);
          if (!ts || Math.abs(nowSec - ts) > maxAgeSeconds) continue;
        }
        if (item.id && /^\d+$/.test(String(item.id))) {
          return String(item.id);
        }
      }
    } catch (err) {
      console.warn("[LeetCommit] Failed to query submissionList:", err);
    }
    return null;
  }

  async function enrichSubmission(payload) {
    const submissionId = String(payload.submissionId);
    // Never trust origin passed from MAIN-world postMessage; always pin to page origin
    const origin = window.location.origin;
    if (!ALLOWED_ORIGIN_RE.test(origin)) {
      throw new Error("Unsupported origin for LeetCode submission.");
    }
    const cachedSubmit = submitCacheById.get(submissionId) || {};
    const checkData = payload.checkData || {};

    // Always fetch authoritative submissionDetails directly from LeetCode GraphQL
    let details = null;
    for (let attempt = 0; attempt < 2 && !details; attempt += 1) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 400));
      }
      try {
        const gqlData = await queryLeetCodeGraphQL(
          origin,
          "submissionDetails",
          SUBMISSION_DETAILS_QUERY,
          { submissionId: Number(submissionId) }
        );
        details = gqlData.submissionDetails || null;
      } catch (err) {
        console.warn("[LeetCommit] Failed to fetch submissionDetails GraphQL:", err);
      }
    }

    if (!details) {
      throw new Error(`Could not verify submission #${submissionId} with LeetCode.`);
    }
    if (details.statusCode !== 10) {
      throw new Error(`Submission #${submissionId} is not Accepted (status ${details.statusCode}).`);
    }

    const titleSlug =
      details?.question?.titleSlug ||
      payload.slugFromUrl ||
      cachedSubmit.slug ||
      extractProblemSlugFromLocation() ||
      "unknown-problem";

    let question = null;
    if (titleSlug && titleSlug !== "unknown-problem") {
      try {
        const qData = await queryLeetCodeGraphQL(
          origin,
          "questionData",
          QUESTION_DATA_QUERY,
          { titleSlug }
        );
        question = qData.question || null;
      } catch (err) {
        console.warn("[LeetCommit] Failed to fetch questionData GraphQL:", err);
      }
    }

    const domTitle = getTitleFallbackFromDom();
    let fallbackFrontendId = null;
    let fallbackTitle = null;
    if (domTitle) {
      const m = domTitle.match(/^([A-Za-z0-9\s-]+)\.\s+(.+)$/);
      if (m) {
        fallbackFrontendId = m[1].trim();
        fallbackTitle = m[2].trim();
      } else {
        fallbackTitle = domTitle;
      }
    }

    let code = details?.code ?? cachedSubmit.typedCode ?? "";
    let editorLangFallback = null;
    if (!code) {
      const monacoData = await requestMonacoEditorCode();
      code = monacoData.code || "";
      editorLangFallback = monacoData.lang;
    }

    const langName =
      details?.lang?.name ||
      cachedSubmit.lang ||
      checkData.lang ||
      editorLangFallback ||
      "txt";
    const langVerbose =
      details?.lang?.verboseName || checkData.prettyLang || langName;

    const problemId =
      question?.questionFrontendId ||
      fallbackFrontendId ||
      question?.questionId ||
      details?.question?.questionId ||
      cachedSubmit.questionId ||
      "";

    const title =
      question?.title ||
      details?.question?.title ||
      fallbackTitle ||
      titleSlug;

    return {
      submissionId,
      problemId: String(problemId),
      questionId: String(question?.questionId || details?.question?.questionId || ""),
      title,
      titleSlug,
      difficulty: question?.difficulty || details?.question?.difficulty || "Medium",
      topicTags: Array.isArray(question?.topicTags)
        ? question.topicTags.map((t) => t.name)
        : [],
      code,
      lang: langName,
      langVerbose,
      runtime: details?.runtimeDisplay || checkData.statusRuntime || "",
      runtimePercentile:
        details?.runtimePercentile ?? checkData.runtimePercentile ?? null,
      memory: details?.memoryDisplay || checkData.statusMemory || "",
      memoryPercentile:
        details?.memoryPercentile ?? checkData.memoryPercentile ?? null,
      timestamp: Number(details?.timestamp || Math.floor(Date.now() / 1000)),
      leetcodeOrigin: origin,
      problemUrl: `${origin}/problems/${titleSlug}/`,
      submissionUrl: `${origin}/problems/${titleSlug}/submissions/${submissionId}/`
    };
  }

  async function processAcceptedSubmission(payload, { force = false } = {}) {
    const submissionId = String(payload?.submissionId || "");
    if (!/^\d+$/.test(submissionId)) return null;
    if (!force && seenSubmissionIds.has(submissionId)) return null;
    seenSubmissionIds.add(submissionId);

    try {
      const submission = await enrichSubmission(payload);
      if (!submission.code) {
        showToast({
          variant: "error",
          title: "Could not read accepted code",
          subtitle: `Submission #${submissionId} was accepted, but LeetCode did not return source code.`,
          actions: []
        });
        return { status: "ERROR", error: "LeetCode did not return source code." };
      }

      showToast({
        variant: "loading",
        title: "Accepted! Checking GitHub sync...",
        subtitle: `${submission.problemId ? `${submission.problemId}. ` : ""}${submission.title} (${submission.langVerbose})`,
        actions: []
      });

      const response = await chrome.runtime.sendMessage({
        type: "SUBMISSION_ACCEPTED",
        submission,
        allowResync: force
      });
      handleBackgroundResponse(response, submission);
      return response;
    } catch (err) {
      const message = err?.message || "Unexpected error processing submission.";
      showToast({
        variant: "error",
        title: "LeetCommit sync failed",
        subtitle: message,
        actions: []
      });
      return { status: "ERROR", error: message };
    }
  }

  function handleBackgroundResponse(response, submission) {
    if (!response) return;

    switch (response.status) {
      case "COMMITTED":
        showToast({
          variant: "success",
          title: "Committed to GitHub!",
          subtitle: `${response.repoFullName} -> ${response.solutionPath}`,
          actions: isSafeHttpsUrl(response.commitUrl)
            ? [
                {
                  label: "View Commit",
                  primary: true,
                  onClick: () => window.open(response.commitUrl, "_blank", "noopener,noreferrer")
                }
              ]
            : []
        });
        break;

      case "UNCHANGED":
        showToast({
          variant: "info",
          title: "Already up to date",
          subtitle: `Identical solution already exists at ${response.solutionPath}`,
          actions: isSafeHttpsUrl(response.fileUrl)
            ? [
                {
                  label: "View File",
                  onClick: () => window.open(response.fileUrl, "_blank", "noopener,noreferrer")
                }
              ]
            : []
        });
        break;

      case "NEEDS_PERMISSION":
        showToast({
          variant: "prompt",
          title: "Accepted! Commit to GitHub?",
          subtitle: `${response.targetSummary} — ${response.solutionPath}`,
          sticky: true,
          actions: [
            {
              label: "Commit Now",
              primary: true,
              onClick: async () => {
                showToast({
                  variant: "loading",
                  title: "Committing to GitHub...",
                  subtitle: response.solutionPath,
                  actions: []
                });
                const res = await chrome.runtime.sendMessage({
                  type: "APPROVE_PENDING_COMMIT",
                  submissionId: submission.submissionId,
                  enableAutoCommit: false
                });
                handleBackgroundResponse(res, submission);
              }
            },
            {
              label: "Always Auto-Commit",
              onClick: async () => {
                showToast({
                  variant: "loading",
                  title: "Enabling Auto-Commit & Pushing...",
                  subtitle: response.solutionPath,
                  actions: []
                });
                const res = await chrome.runtime.sendMessage({
                  type: "APPROVE_PENDING_COMMIT",
                  submissionId: submission.submissionId,
                  enableAutoCommit: true
                });
                handleBackgroundResponse(res, submission);
              }
            },
            {
              label: "Skip",
              onClick: async () => {
                await chrome.runtime.sendMessage({
                  type: "DISMISS_PENDING_COMMIT",
                  submissionId: submission.submissionId
                });
                removeToast();
              }
            }
          ]
        });
        break;

      case "NEEDS_GITHUB_CONNECTION":
        showToast({
          variant: "prompt",
          title: "Solution Accepted! Connect GitHub",
          subtitle: `${submission.problemId ? `${submission.problemId}. ` : ""}${submission.title} (${submission.langVerbose}) is ready to commit.`,
          sticky: true,
          actions: [
            {
              label: "Connect GitHub & Commit",
              primary: true,
              onClick: async () => {
                await chrome.runtime.sendMessage({
                  type: "OPEN_CONNECT_WINDOW"
                });
              }
            },
            {
              label: "Dismiss",
              onClick: async () => {
                await chrome.runtime.sendMessage({
                  type: "DISMISS_PENDING_COMMIT",
                  submissionId: submission.submissionId
                });
                removeToast();
              }
            }
          ]
        });
        break;

      case "DISABLED":
        removeToast();
        break;

      case "ERROR":
      default:
        showToast({
          variant: "error",
          title: "GitHub commit failed",
          subtitle: response.error || "Check your GitHub connection and permissions.",
          sticky: true,
          actions: [
            {
              label: "Retry",
              primary: true,
              onClick: async () => {
                showToast({
                  variant: "loading",
                  title: "Retrying commit...",
                  subtitle: submission.title,
                  actions: []
                });
                const res = await chrome.runtime.sendMessage({
                  type: "APPROVE_PENDING_COMMIT",
                  submissionId: submission.submissionId,
                  enableAutoCommit: false
                });
                handleBackgroundResponse(res, submission);
              }
            },
            {
              label: "Open Setup",
              onClick: () => chrome.runtime.sendMessage({ type: "OPEN_CONNECT_WINDOW" })
            }
          ]
        });
        break;
    }
  }

  // Shadow DOM toast UI so LeetCode styles never leak or collide
  function ensureToastHost() {
    let host = document.getElementById(HOST_ELEMENT_ID);
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_ELEMENT_ID;
      host.style.cssText =
        'position:fixed;bottom:20px;right:20px;z-index:2147483647;font-family:"Segoe UI Variable Text","Segoe UI","SF Pro Text",system-ui,-apple-system,sans-serif;';
      (document.body || document.documentElement).appendChild(host);
    }
    if (!host.shadowRoot) {
      host.attachShadow({ mode: "open" });
    }
    return host.shadowRoot;
  }

  function removeToast() {
    if (toastDismissTimer) {
      clearTimeout(toastDismissTimer);
      toastDismissTimer = null;
    }
    const host = document.getElementById(HOST_ELEMENT_ID);
    if (host?.shadowRoot) {
      host.shadowRoot.innerHTML = "";
    }
  }

  function showToast({ variant = "info", title, subtitle, actions = [], sticky = false }) {
    if (toastDismissTimer) {
      clearTimeout(toastDismissTimer);
      toastDismissTimer = null;
    }

    const root = ensureToastHost();
    root.innerHTML = "";

    const style = document.createElement("style");
    style.textContent = `
      .card {
        width: 364px;
        max-width: calc(100vw - 32px);
        background: #17191e;
        color: #f1f3f7;
        border: 1px solid #282c36;
        border-left: 3px solid #939aa8;
        border-radius: 10px;
        padding: 13px 15px;
        box-shadow: 0 16px 36px rgba(0, 0, 0, 0.5);
        font-family: "Segoe UI Variable Text", "Segoe UI", "SF Pro Text", system-ui, -apple-system, sans-serif;
        display: flex;
        flex-direction: column;
        gap: 9px;
        cursor: pointer;
        transition: border-color 140ms ease, background 140ms ease;
        animation: lcSlideIn 160ms cubic-bezier(0.16, 1, 0.3, 1);
      }
      .card.variant-success { border-left-color: #22c55e; }
      .card.variant-prompt { border-left-color: #f59e0b; }
      .card.variant-loading { border-left-color: #f59e0b; }
      .card.variant-error { border-left-color: #ef4444; }
      .card:hover {
        border-color: #373d4b;
        background: #1b1e25;
      }
      @keyframes lcSlideIn {
        from { opacity: 0; transform: translateY(8px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
      }
      .badge-title {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 13.5px;
        font-weight: 600;
        line-height: 1.3;
        letter-spacing: -0.01em;
      }
      .dot {
        width: 7px;
        height: 7px;
        border-radius: 999px;
        flex-shrink: 0;
      }
      .dot.success { background: #22c55e; }
      .dot.prompt { background: #f59e0b; }
      .dot.loading { background: #f59e0b; }
      .dot.error { background: #ef4444; }
      .dot.info { background: #939aa8; }
      .close {
        background: transparent;
        border: none;
        color: #939aa8;
        cursor: pointer;
        font-size: 16px;
        line-height: 1;
        padding: 2px 5px;
        border-radius: 5px;
      }
      .close:hover { color: #f1f3f7; background: #21242c; }
      .subtitle {
        font-family: "Cascadia Mono", "JetBrains Mono", "Consolas", ui-monospace, monospace;
        font-size: 11.5px;
        color: #939aa8;
        line-height: 1.45;
        word-break: break-word;
        background: #111317;
        border: 1px solid #282c36;
        border-radius: 6px;
        padding: 6px 8px;
      }
      .brand {
        font-family: "Cascadia Mono", "JetBrains Mono", "Consolas", ui-monospace, monospace;
        font-size: 10.5px;
        color: #666e7d;
        font-weight: 600;
        margin-bottom: 2px;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      button.btn {
        border-radius: 6px;
        padding: 6px 10px;
        font-family: inherit;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid #373d4b;
        background: #21242c;
        color: #f1f3f7;
        transition: background 120ms ease;
      }
      button.btn:hover { background: #2b2f3a; }
      button.btn.primary {
        background: #22c55e;
        border-color: #22c55e;
        color: #052e16;
      }
      button.btn.primary:hover { background: #4ade80; border-color: #4ade80; }
      .open-hint {
        padding-top: 6px;
        border-top: 1px solid #282c36;
        font-size: 11px;
        color: #939aa8;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
    `;

    const card = document.createElement("div");
    card.className = `card variant-${variant}`;
    card.setAttribute("role", "status");

    const header = document.createElement("div");
    header.className = "header";

    const titleWrap = document.createElement("div");
    const brand = document.createElement("div");
    brand.className = "brand";
    brand.textContent = "LeetCommit";

    const badgeTitle = document.createElement("div");
    badgeTitle.className = "badge-title";
    const dot = document.createElement("span");
    dot.className = `dot ${variant}`;
    const titleSpan = document.createElement("span");
    titleSpan.textContent = title;
    badgeTitle.append(dot, titleSpan);

    titleWrap.append(brand, badgeTitle);

    const closeBtn = document.createElement("button");
    closeBtn.className = "close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close notification");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", (e) => {
      e?.stopPropagation?.();
      removeToast();
    });

    header.append(titleWrap, closeBtn);
    card.appendChild(header);

    if (subtitle) {
      const subEl = document.createElement("div");
      subEl.className = "subtitle";
      subEl.textContent = subtitle;
      card.appendChild(subEl);
    }

    if (actions.length > 0) {
      const actionsRow = document.createElement("div");
      actionsRow.className = "actions";
      for (const act of actions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = act.primary ? "btn primary" : "btn";
        btn.textContent = act.label;
        btn.addEventListener("click", (e) => {
          e?.stopPropagation?.();
          return act.onClick(e);
        });
        actionsRow.appendChild(btn);
      }
      card.appendChild(actionsRow);
    }

    const openHint = document.createElement("div");
    openHint.className = "open-hint";
    openHint.textContent = "Click card to open dashboard & solved stats";
    card.appendChild(openHint);

    card.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "OPEN_CONNECT_WINDOW" }).catch(() => {});
    });

    root.append(style, card);

    if (!sticky && variant !== "loading") {
      toastDismissTimer = setTimeout(removeToast, 9000);
    }
  }

  // Receive messages from MAIN-world network interceptor
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== MESSAGE_SOURCE) return;
    const { type, payload } = event.data;

    if (type === "LEETCODE_SUBMIT_STARTED" && payload?.submissionId) {
      submitCacheById.set(String(payload.submissionId), payload);
      lastSubmitClickAt = Date.now();
    } else if (type === "LEETCODE_SUBMISSION_ACCEPTED") {
      processAcceptedSubmission(payload);
    }
  });

  // Receive status updates or explicit scan requests from Service Worker / Popup
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "SYNC_RESULT_NOTIFICATION" && message.result) {
      handleBackgroundResponse(message.result, message.submission || {});
      return false;
    }

    if (message?.type === "SCAN_LATEST_ACCEPTED") {
      (async () => {
        const slug = extractProblemSlugFromLocation();
        if (!slug) {
          sendResponse({
            ok: false,
            error: "Open a LeetCode problem page (leetcode.com/problems/...) first."
          });
          return;
        }
        const subId =
          extractSubmissionIdFromLocation() ||
          (await findLatestAcceptedSubmissionId(window.location.origin, slug));
        if (!subId) {
          sendResponse({
            ok: false,
            error: "No Accepted submission found for this problem yet. Solve and Submit first!"
          });
          return;
        }
        const result = await processAcceptedSubmission(
          {
            submissionId: subId,
            slugFromUrl: slug,
            origin: window.location.origin,
            timestamp: Date.now()
          },
          { force: true }
        );
        sendResponse({ ok: true, submissionId: subId, result });
      })();
      return true;
    }

    return false;
  });

  // Track Submit button clicks as an auxiliary signal for DOM fallback
  document.addEventListener(
    "click",
    (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      const btn = target.closest('button, [role="button"]');
      if (!btn) return;
      const locator = btn.getAttribute("data-e2e-locator") || "";
      const text = (btn.textContent || "").trim();
      if (locator === "console-submit-button" || text === "Submit") {
        lastSubmitClickAt = Date.now();
      }
    },
    true
  );

  // DOM fallback observer (handles dynamic layouts even when URL stays on /problems/{slug}/?envType=...)
  let domFallbackScheduled = false;
  function initDomFallbackObserver() {
    const rootTarget = document.body || document.documentElement;
    if (!rootTarget) return;

    const observer = new MutationObserver(() => {
      if (domFallbackScheduled) return;
      if (Date.now() - lastSubmitClickAt > 180_000) return;

      const resultEl = document.querySelector('[data-e2e-locator="submission-result"]');
      if (!resultEl || !resultEl.textContent?.includes("Accepted")) return;

      const slug = extractProblemSlugFromLocation();
      if (!slug) return;

      domFallbackScheduled = true;
      setTimeout(async () => {
        domFallbackScheduled = false;
        const subId =
          extractSubmissionIdFromLocation() ||
          extractSubmissionIdFromDomLinks() ||
          (await findLatestAcceptedSubmissionId(window.location.origin, slug, {
            maxAgeSeconds: 180
          }));
        if (!subId || seenSubmissionIds.has(subId)) return;

        await processAcceptedSubmission({
          submissionId: subId,
          slugFromUrl: slug,
          origin: window.location.origin,
          timestamp: Date.now()
        });
      }, 1500);
    });

    observer.observe(rootTarget, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initDomFallbackObserver, { once: true });
  } else {
    initDomFallbackObserver();
  }
})();
