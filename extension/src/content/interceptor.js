(() => {
  if (window.location?.pathname?.startsWith("/accounts/")) return;
  if (window.__leetCommitInterceptorInstalled) return;
  window.__leetCommitInterceptorInstalled = true;

  const MESSAGE_SOURCE = "leetcommit-interceptor";
  const BRIDGE_SOURCE = "leetcommit-bridge";
  const SUBMIT_URL_RE = /\/problems\/([^/?#]+)\/submit\/?(?:[?#].*)?$/;
  const CHECK_URL_RE = /\/submissions\/detail\/(\d+)\/check\/?(?:[?#].*)?$/;
  const GRAPHQL_URL_RE = /\/graphql\/?(?:[?#].*)?$/;

  const recentSubmissionIds = new Set();

  function emit(type, payload) {
    try {
      window.postMessage({ source: MESSAGE_SOURCE, type, payload }, window.location.origin);
    } catch {
      // Ignore postMessage failures on unusual frames
    }
  }

  function extractUrlString(input) {
    if (typeof input === "string") return input;
    if (input && typeof input.url === "string") return input.url;
    return "";
  }

  function safeJsonParse(raw) {
    if (typeof raw !== "string" || !raw.trim()) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function handleSubmitRequestResponse(url, requestBody, responseData) {
    const match = url.match(SUBMIT_URL_RE);
    if (!match) return;
    const slug = match[1];
    const reqJson = safeJsonParse(requestBody);
    const submissionId = responseData?.submission_id;
    if (!submissionId || !/^\d+$/.test(String(submissionId))) return;

    const idStr = String(submissionId);
    recentSubmissionIds.add(idStr);

    emit("LEETCODE_SUBMIT_STARTED", {
      submissionId: idStr,
      slug,
      typedCode: reqJson?.typed_code || null,
      lang: reqJson?.lang || null,
      questionId: reqJson?.question_id ? String(reqJson.question_id) : null,
      origin: window.location.origin,
      timestamp: Date.now()
    });
  }

  function handleCheckResponse(url, responseData) {
    const match = url.match(CHECK_URL_RE);
    if (!match || !responseData || typeof responseData !== "object") return;

    const submissionId = match[1];
    if (responseData.state !== "SUCCESS") return;

    const isAccepted =
      responseData.status_code === 10 || responseData.status_msg === "Accepted";
    if (!isAccepted) return;

    emit("LEETCODE_SUBMISSION_ACCEPTED", {
      submissionId,
      slugFromUrl: extractProblemSlugFromLocation(),
      checkData: {
        statusCode: responseData.status_code ?? 10,
        statusMsg: responseData.status_msg || "Accepted",
        statusRuntime: responseData.status_runtime || null,
        statusMemory: responseData.status_memory || null,
        runtimePercentile: responseData.runtime_percentile ?? null,
        memoryPercentile: responseData.memory_percentile ?? null,
        totalCorrect: responseData.total_correct ?? null,
        totalTestcases: responseData.total_testcases ?? null,
        lang: responseData.lang || null,
        prettyLang: responseData.pretty_lang || null
      },
      isTrackedSubmit: recentSubmissionIds.has(submissionId),
      origin: window.location.origin,
      timestamp: Date.now()
    });
  }

  function handleGraphqlResponse(url, responseData, requestBody = null) {
    if (!GRAPHQL_URL_RE.test(url) || !responseData || typeof responseData !== "object") return;
    const details = responseData?.data?.submissionDetails;
    if (!details || typeof details !== "object") return;

    const isAccepted = details.statusCode === 10 || details.statusMsg === "Accepted";
    if (!isAccepted) return;

    const reqJson = safeJsonParse(requestBody);
    const reqSubmissionId = reqJson?.variables?.submissionId;

    // Guard against firing when browsing old historical submissions
    const subId = details.id
      ? String(details.id)
      : reqSubmissionId
        ? String(reqSubmissionId)
        : extractSubmissionIdFromLocation();
    if (!subId || !/^\d+$/.test(subId)) return;

    const nowSec = Math.floor(Date.now() / 1000);
    const subTs = Number(details.timestamp || 0);
    const isFresh =
      recentSubmissionIds.has(subId) ||
      (subTs > 0 && Math.abs(nowSec - subTs) <= 180);

    if (!isFresh) return;

    emit("LEETCODE_SUBMISSION_ACCEPTED", {
      submissionId: subId,
      slugFromUrl: details.question?.titleSlug || extractProblemSlugFromLocation(),
      graphqlDetails: details,
      isTrackedSubmit: true,
      origin: window.location.origin,
      timestamp: Date.now()
    });
  }

  function extractProblemSlugFromLocation() {
    const match = window.location.pathname.match(/^\/problems\/([^/?#]+)/);
    return match ? match[1] : null;
  }

  function extractSubmissionIdFromLocation() {
    const match = window.location.pathname.match(/\/submissions\/(\d+)/);
    return match ? match[1] : null;
  }

  async function readFetchRequestBody(resource, init) {
    try {
      if (typeof init?.body === "string") return init.body;
      if (typeof Request !== "undefined" && resource instanceof Request && !resource.bodyUsed) {
        return await resource.clone().text();
      }
    } catch {
      return null;
    }
    return null;
  }

  function extractXhrJson(xhr) {
    try {
      const responseType = xhr.responseType || "";
      if (responseType === "" || responseType === "text") {
        return safeJsonParse(xhr.responseText);
      }
      if (responseType === "json") {
        return xhr.response && typeof xhr.response === "object" ? xhr.response : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  // Allow bridge in ISOLATED world to request Monaco editor code as a fallback
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== BRIDGE_SOURCE) return;
    if (event.data?.type === "LEETCODE_REQUEST_EDITOR_CODE") {
      let code = "";
      let lang = null;
      try {
        const editors = window.monaco?.editor?.getEditors?.() || [];
        const active = editors[0];
        if (active) {
          code = active.getValue?.() || "";
          lang = active.getModel?.()?.getLanguageId?.() || null;
        }
      } catch {
        // Ignore if Monaco is unavailable
      }
      emit("LEETCODE_EDITOR_CODE_RESPONSE", {
        requestId: event.data.requestId,
        code,
        lang
      });
    }
  });

  // Patch window.fetch
  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = async function (...args) {
      const [resource, init] = args;
      const url = extractUrlString(resource);
      const method = (init?.method || resource?.method || "GET").toUpperCase();
      const shouldInspect =
        Boolean(url) &&
        (SUBMIT_URL_RE.test(url) || CHECK_URL_RE.test(url) || GRAPHQL_URL_RE.test(url));

      const requestBody = shouldInspect
        ? await readFetchRequestBody(resource, init)
        : null;

      const response = await originalFetch.apply(this, args);

      try {
        if (shouldInspect) {
          const cloned = response.clone();
          cloned
            .json()
            .then((data) => {
              if (method === "POST" && SUBMIT_URL_RE.test(url)) {
                handleSubmitRequestResponse(url, requestBody, data);
              } else if (CHECK_URL_RE.test(url)) {
                handleCheckResponse(url, data);
              } else if (GRAPHQL_URL_RE.test(url)) {
                handleGraphqlResponse(url, data, requestBody);
              }
            })
            .catch(() => {
              // Ignore non-JSON payloads
            });
        }
      } catch {
        // Never disrupt LeetCode's native fetch flow
      }

      return response;
    };
  }

  // Patch XMLHttpRequest as backup
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__leetCommitMethod = String(method || "GET").toUpperCase();
    this.__leetCommitUrl = typeof url === "string" ? url : String(url || "");
    return origOpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function (body) {
    const url = this.__leetCommitUrl || "";
    const method = this.__leetCommitMethod || "GET";
    const reqBody = typeof body === "string" ? body : null;

    if (url && (SUBMIT_URL_RE.test(url) || CHECK_URL_RE.test(url) || GRAPHQL_URL_RE.test(url))) {
      this.addEventListener("load", () => {
        try {
          if (this.status < 200 || this.status >= 300) return;
          const parsed = extractXhrJson(this);
          if (!parsed) return;
          if (method === "POST" && SUBMIT_URL_RE.test(url)) {
            handleSubmitRequestResponse(url, reqBody, parsed);
          } else if (CHECK_URL_RE.test(url)) {
            handleCheckResponse(url, parsed);
          } else if (GRAPHQL_URL_RE.test(url)) {
            handleGraphqlResponse(url, parsed, reqBody);
          }
        } catch {
          // Never disrupt page XHR handlers
        }
      });
    }

    return origSend.apply(this, arguments);
  };
})();
