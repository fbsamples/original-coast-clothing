/**
 * Copyright 2026-present, Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

"use strict";

const assert = require("node:assert/strict"),
  { setImmediate } = require("node:timers/promises"),
  { afterEach, before, test } = require("node:test"),
  express = require("express"),
  config = require("../services/config");

const INTENT = "customer_support";
const ENV = "CUSTOMER_CARE_INTENT";
const REQUEST = "I was charged twice.";
const CARE_OPTIONS = ["CARE_ORDER", "CARE_BILLING", "CARE_OTHER"];
let webhook;
let graph;

before((t) => {
  require("node-fetch");
  const fetchModule = require.cache[require.resolve("node-fetch")];
  t.mock.method(fetchModule, "exports", () => assert.fail("unexpected fetch"));
  graph = require("../services/graph-api");
  t.mock.method(config, "checkEnvVariables", () => {});
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "dir", () => {});
  t.mock.method(express.application, "listen", function () {
    webhook = this._router.stack.find(
      ({ route }) => route && route.path === "/webhook" && route.methods.post
    ).route.stack[0].handle;
  });
  require("../app");
});

const originalIntent = process.env[ENV];
afterEach(() => {
  if (originalIntent === undefined) {
    delete process.env[ENV];
  } else {
    process.env[ENV] = originalIntent;
  }
});

function intent(name = INTENT, confidence = 0.97) {
  return { id: `fixture-${name}`, name, confidence };
}

async function dispatch(t, message, psid = "fixture-customer") {
  const sent = [];
  const send = t.mock.method(graph, "callSendApi", (body) => sent.push(body));
  const profile = t.mock.method(graph, "getUserProfile", async () => ({
    firstName: "Shopper",
    locale: "en_US"
  }));
  const timers = t.mock.method(global, "setTimeout", (callback) => callback());
  try {
    let acknowledged = false;
    webhook(
      {
        body: {
          object: "page",
          entry: [
            {
              messaging: [
                {
                  sender: { id: psid },
                  recipient: { id: "fixture-page" },
                  message
                }
              ]
            }
          ]
        }
      },
      {
        status(code) {
          assert.equal(code, 200);
          return this;
        },
        send(body) {
          assert.equal(body, "EVENT_RECEIVED");
          acknowledged = true;
        }
      }
    );
    assert.ok(acknowledged);
    await setImmediate();
    for (const { recipient } of sent) {
      assert.deepEqual(recipient, { id: psid });
    }
    return sent.map(({ message: response }) => response);
  } finally {
    send.mock.restore();
    profile.mock.restore();
    timers.mock.restore();
  }
}

function assertCare(replies) {
  assert.equal(replies.length, 1);
  assert.deepEqual(
    replies[0].quick_replies.map(({ payload }) => payload),
    CARE_OPTIONS
  );
}

function assertFallback(replies) {
  assert.equal(replies.length, 3);
  assert.match(replies[0].text, /Sorry/);
}

test("a configured exact intent opens customer care without a help keyword", async (t) => {
  process.env[ENV] = INTENT;
  assertCare(
    await dispatch(t, {
      text: REQUEST,
      nlpv2: { intents: [intent("shipping", 0.4), intent(INTENT, 0.9)] }
    })
  );
});

test("the help keyword still works with NLP unset, disabled, or negative", async (t) => {
  delete process.env[ENV];
  assertCare(await dispatch(t, { text: "Could you help me?" }));
  assertFallback(
    await dispatch(t, { text: REQUEST, nlpv2: { intents: [intent()] } })
  );
  process.env[ENV] = INTENT;
  assertCare(
    await dispatch(t, {
      text: "Could you help me?",
      nlpv2: { intents: [intent("shipping")] }
    })
  );
});

for (const [label, nlpv2] of [
  ["missing response", undefined],
  ["legacy response", { entities: { intent: [intent()] } }],
  ["error response", { errors: [{ code: "timeout" }] }],
  ["empty list", { intents: [] }],
  ["malformed list", { intents: { 0: intent() } }],
  [
    "malformed entries",
    { intents: [null, {}, intent(INTENT, "0.97"), intent(INTENT, 1.1)] }
  ],
  ["low confidence", { intents: [intent(INTENT, 0.89)] }],
  ["different name", { intents: [intent("Customer_Support")] }],
  [
    "stronger competing intent",
    { intents: [intent(), intent("shipping", 0.99)] }
  ],
  ["tied competing intent", { intents: [intent("shipping"), intent()] }]
]) {
  test(`does not route on ${label}`, async (t) => {
    process.env[ENV] = INTENT;
    assertFallback(await dispatch(t, { text: REQUEST, nlpv2 }));
  });
}

test("the legacy nlp field is not a source of customer care intents", async (t) => {
  process.env[ENV] = INTENT;
  assertFallback(
    await dispatch(t, { text: REQUEST, nlp: { intents: [intent()] } })
  );
});

test("text with only whitespace does not route to customer care", async (t) => {
  process.env[ENV] = INTENT;
  assertFallback(
    await dispatch(t, { text: "  ", nlpv2: { intents: [intent()] } })
  );
});

test("recognized text, buttons and attachments retain their existing priority", async (t) => {
  for (const message of [
    { text: "start over" },
    { text: "Hi", nlp: { entities: { greetings: [{ confidence: 1 }] } } },
    { text: "12345" },
    { text: "#improve" },
    { text: REQUEST, quick_reply: { payload: "GET_STARTED" } },
    { text: REQUEST, attachments: [{ type: "image" }] }
  ]) {
    delete process.env[ENV];
    const regular = await dispatch(t, message);
    assert.ok(regular.length > 0);
    process.env[ENV] = INTENT;
    assert.deepEqual(
      await dispatch(t, { ...message, nlpv2: { intents: [intent()] } }),
      regular
    );
  }
});
