/**
 * Copyright 2026-present, Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

"use strict";

const assert = require("node:assert/strict"),
  test = require("node:test"),
  express = require("express"),
  config = require("../services/config");

Object.assign(config, {
  appId: "test-app",
  pageId: "test-page",
  appSecret: "test-app-secret",
  pageAccesToken: "test-page-token",
  verifyToken: "test-verify-token",
  appUrl: "https://sample.invalid"
});

const fetchPath = require.resolve("node-fetch"),
  originalFetch = require(fetchPath);
let fetchGraph;
require.cache[fetchPath].exports = (...args) => fetchGraph(...args);
const GraphApi = require("../services/graph-api");
require.cache[fetchPath].exports = originalFetch;

const Profile = require("../services/profile");
const originalListen = express.application.listen,
  originalCheck = config.checkEnvVariables;
let profileRoute;
express.application.listen = function () {
  profileRoute = this._router.stack.find(
    (layer) => layer.route && layer.route.path === "/profile"
  ).route.stack[0].handle;
};
config.checkEnvVariables = () => {};
try {
  require("../app");
} finally {
  express.application.listen = originalListen;
  config.checkEnvVariables = originalCheck;
}

function graphResponse(body, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body };
}

function runProfile(mode) {
  const response = {
    body: "",
    ended: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(chunk) {
      this.write(chunk);
      this.end();
      return this;
    },
    write(chunk) {
      this.body += chunk;
    },
    end() {
      this.ended = true;
    }
  };
  const finished = profileRoute(
    { query: { mode, verify_token: config.verifyToken } },
    response,
    (error) => {
      throw error;
    }
  );
  return { response, finished };
}

const defaultFields =
  "messages, messaging_postbacks, messaging_optins, " +
  "message_deliveries, messaging_referrals";

for (const [mode, success, fields] of [
  ["webhook", /Set app test-app call to/, defaultFields],
  ["private-reply", /Set Page Feed Webhook/, `${defaultFields}, feed`]
]) {
  test(`${mode} waits for both subscriptions without changing the requests`, async () => {
    const calls = [],
      succeeded = graphResponse({ success: true });
    let finishPage;
    const pageResult = new Promise((resolve) => {
      finishPage = resolve;
    });
    fetchGraph = (url, { signal, ...options }) => {
      assert.ok(signal instanceof AbortSignal);
      calls.push({
        path: url.pathname,
        params: Object.fromEntries(url.searchParams),
        options
      });
      return url.pathname.endsWith("/subscriptions")
        ? Promise.resolve(succeeded)
        : pageResult;
    };
    const { response, finished } = runProfile(mode);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(response.ended, false);
    assert.doesNotMatch(response.body, success);
    assert.deepEqual(calls, [
      {
        path: "/v11.0/test-app/subscriptions",
        params: {
          access_token: "test-app|test-app-secret",
          object: "page",
          callback_url: "https://sample.invalid/webhook",
          verify_token: "test-verify-token",
          fields,
          include_values: "true"
        },
        options: {
          method: "POST",
          headers: { "Content-Type": "application/json" }
        }
      },
      {
        path: "/v11.0/test-page/subscribed_apps",
        params: { access_token: "test-page-token", subscribed_fields: fields },
        options: { method: "POST" }
      }
    ]);
    finishPage(succeeded);
    await finished;
    assert.equal(response.statusCode, 200);
    assert.equal(response.ended, true);
    assert.match(response.body, success);
  });
}

for (const [description, mode, edge, result] of [
  [
    "app HTTP failure",
    "webhook",
    "/subscriptions",
    () => graphResponse({ success: true }, false)
  ],
  [
    "Page API rejection",
    "private-reply",
    "/subscribed_apps",
    () => graphResponse({ success: false })
  ],
  [
    "missing app confirmation",
    "webhook",
    "/subscriptions",
    () => graphResponse({})
  ],
  [
    "Graph error in a successful HTTP response",
    "webhook",
    "/subscribed_apps",
    () => graphResponse({ error: { message: "mock Graph error" } })
  ],
  [
    "Page transport failure",
    "webhook",
    "/subscribed_apps",
    () => Promise.reject(new Error("offline test failure"))
  ],
  [
    "invalid app response body",
    "private-reply",
    "/subscriptions",
    () => ({ ok: true, json: async () => JSON.parse("not json") })
  ]
]) {
  test(`does not report webhook success on ${description}`, async () => {
    fetchGraph = async (url) =>
      url.pathname.endsWith(edge) ? result() : graphResponse({ success: true });
    const { response, finished } = runProfile(mode);
    await finished;
    assert.equal(response.statusCode, 200);
    assert.equal(response.ended, true);
    assert.match(response.body, /Webhook setup was not confirmed\./);
    assert.doesNotMatch(response.body, /&#9989;/);
  });
}

async function captureSubscriptionLogs(run) {
  const messages = [],
    originalLog = console.log,
    originalError = console.error;
  console.log = console.error = (...args) => messages.push(args);
  try {
    await run();
    return messages;
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

const rawDetails = "https://mock.invalid/?access_token=not-a-real-token";

test("logs only operation names for unexpected subscription rejections", async () => {
  const originalTimeout = AbortSignal.timeout;
  let fetchCalls = 0;
  AbortSignal.timeout = () => {
    throw new Error(rawDetails);
  };
  fetchGraph = async () => {
    fetchCalls++;
    return graphResponse({ success: true });
  };
  try {
    const messages = await captureSubscriptionLogs(async () => {
      const { response, finished } = runProfile("webhook");
      await finished;
      assert.match(response.body, /Webhook setup was not confirmed\./);
      assert.doesNotMatch(response.body, /&#9989;/);
    });
    assert.equal(fetchCalls, 0);
    assert.deepEqual(messages, [
      [
        "Unable to confirm the app webhook subscription: unexpected preparation failure."
      ],
      [
        "Unable to confirm the Page webhook subscription: unexpected preparation failure."
      ]
    ]);
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
});

for (const [description, result, diagnostic] of [
  [
    "numeric Graph codes",
    () => ({
      ...graphResponse(
        { error: { code: 190, error_subcode: 463, message: rawDetails } },
        false
      ),
      statusText: rawDetails
    }),
    "Graph error (HTTP 400, code 190, subcode 463)"
  ],
  [
    "non-numeric Graph codes",
    () => graphResponse({ error: { code: "190", error_subcode: rawDetails } }),
    "Graph error (HTTP 200)"
  ],
  [
    "transport failure before headers",
    () => Promise.reject(new Error(rawDetails)),
    "transport failure"
  ],
  [
    "transport failure reading the body",
    () => ({
      ...graphResponse({}),
      json: async () => {
        throw new originalFetch.FetchError(rawDetails, "system");
      }
    }),
    "transport failure (HTTP 200)"
  ],
  [
    "invalid JSON from Graph",
    () => ({
      ...graphResponse({}, false),
      json: async () => {
        throw new originalFetch.FetchError(rawDetails, "invalid-json");
      }
    }),
    "invalid JSON (HTTP 400)"
  ],
  [
    "an unconfirmed result",
    () => graphResponse({ success: false, detail: rawDetails }),
    "unconfirmed result (HTTP 200)"
  ]
]) {
  test(`logs only safe diagnostics for ${description}`, async () => {
    fetchGraph = async (url) =>
      url.pathname.endsWith("/subscriptions")
        ? result()
        : graphResponse({ success: true });
    const messages = await captureSubscriptionLogs(async () => {
      const { response, finished } = runProfile("webhook");
      await finished;
      assert.match(response.body, /Webhook setup was not confirmed\./);
      assert.doesNotMatch(response.body, /&#9989;/);
    });
    assert.deepEqual(messages, [
      [`Unable to confirm the app webhook subscription: ${diagnostic}.`]
    ]);
  });
}

test("subscription timeout leaves a delayed Page response unconfirmed", async () => {
  const deadlines = [],
    originalTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (milliseconds) => {
    const controller = new AbortController();
    deadlines.push({ milliseconds, controller });
    return controller.signal;
  };
  fetchGraph = async (url, { signal }) => {
    if (url.pathname.endsWith("/subscriptions")) {
      return graphResponse({ success: true });
    }
    return {
      ok: true,
      status: 200,
      json: () =>
        new Promise((_resolve, reject) => {
          if (signal) {
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true
            });
          }
        })
    };
  };
  try {
    const messages = await captureSubscriptionLogs(async () => {
      const { response, finished } = runProfile("webhook");
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(
        deadlines.map(({ milliseconds }) => milliseconds),
        [10000, 10000]
      );
      assert.equal(response.ended, false);
      deadlines[1].controller.abort(new Error(rawDetails));
      await finished;
      assert.equal(response.statusCode, 200);
      assert.equal(response.ended, true);
      assert.match(response.body, /Webhook setup was not confirmed\./);
      assert.doesNotMatch(response.body, /&#9989;/);
    });
    assert.deepEqual(messages, [
      [
        "Unable to confirm the Page webhook subscription: deadline exceeded (HTTP 200)."
      ]
    ]);
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
});

test("a non-HTTPS callback reports the existing error without starting setup", async () => {
  const originalAppUrl = config.appUrl;
  let graphCalls = 0;
  config.appUrl = "http://sample.invalid";
  fetchGraph = async () => {
    graphCalls++;
    return graphResponse({ success: true });
  };
  try {
    const { response, finished } = runProfile("webhook");
    await finished;
    assert.equal(graphCalls, 0);
    assert.equal(response.statusCode, 200);
    assert.equal(response.ended, true);
    assert.equal(
      response.body,
      "ERROR - Need a proper API_URL in the .env file"
    );
  } finally {
    config.appUrl = originalAppUrl;
  }
});

test("all mode completes other setup steps when the webhook is not confirmed", async () => {
  const calls = [],
    methods = ["setThread", "setPersonas", "setWhitelistedDomains"],
    originals = methods.map((method) => Profile.prototype[method]),
    originalNLP = GraphApi.callNLPConfigsAPI;
  for (const method of methods) {
    Profile.prototype[method] = () => calls.push(method);
  }
  GraphApi.callNLPConfigsAPI = () => calls.push("nlp");
  fetchGraph = async (url) =>
    graphResponse({ success: url.pathname.endsWith("/subscriptions") });
  try {
    const { response, finished } = runProfile("all");
    await finished;
    assert.equal(response.ended, true);
    assert.match(response.body, /Webhook setup was not confirmed\./);
    assert.doesNotMatch(response.body, /Set app test-app call to/);
    assert.deepEqual(calls, [
      "setThread",
      "setPersonas",
      "nlp",
      "setWhitelistedDomains"
    ]);
  } finally {
    methods.forEach((method, index) => {
      Profile.prototype[method] = originals[index];
    });
    GraphApi.callNLPConfigsAPI = originalNLP;
  }
});
