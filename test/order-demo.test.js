/**
 * Copyright 2026-present, Meta Platforms, Inc. and affiliates.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

"use strict";

const assert = require("node:assert/strict"),
  { before, test } = require("node:test"),
  i18n = require("../i18n.config");

let Receive;
let graph;

before((t) => {
  require("node-fetch");
  const fetchModule = require.cache[require.resolve("node-fetch")];
  t.mock.method(fetchModule, "exports", () => assert.fail("unexpected fetch"));
  require("../services/config").appUrl = "https://sample.invalid";
  t.mock.method(console, "log", () => {});
  graph = require("../services/graph-api");
  Receive = require("../services/receive");
});

function reply(t, event) {
  const sent = [];
  const send = t.mock.method(graph, "callSendApi", (body) => sent.push(body));
  const timers = t.mock.method(global, "setTimeout", (callback) => callback());
  try {
    new Receive({ psid: "fixture-customer" }, event, false).handleMessage();
    return sent.map(({ recipient, message }) => {
      assert.deepEqual(recipient, { id: "fixture-customer" });
      return message;
    });
  } finally {
    timers.mock.restore();
    send.mock.restore();
  }
}

function quickReply(payload) {
  return { message: { quick_reply: { payload } } };
}

test("the order demos disclose the mock and show the same sample card", (t) => {
  i18n.setLocale("en_US");
  const [menu] = reply(t, { postback: { payload: "TRACK_ORDER" } });
  assert.equal(menu.text, "Order status demo. Choose an option.");
  assert.deepEqual(
    menu.quick_replies.map(({ title, payload }) => [title, payload]),
    [
      ["Account link demo", "LINK_ORDER"],
      ["Try a demo number", "SEARCH_ORDER"],
      ["Talk to an agent", "CARE_ORDER"]
    ]
  );

  const [notice, linkedCard, ...extra] = reply(t, quickReply("LINK_ORDER"));
  assert.deepEqual(notice, {
    text: "This is a demo. No account was linked and no orders were looked up."
  });
  assert.deepEqual(extra, []);
  assert.deepEqual(reply(t, quickReply("SEARCH_ORDER")), [
    { text: "Try the sample number 12345. Do not enter a real order number." }
  ]);

  assert.deepEqual(reply(t, { message: { text: "12345" } }), [linkedCard]);
  assert.deepEqual(linkedCard.attachment.payload.elements, [
    {
      title: "Sample status: In transit",
      subtitle: "",
      image_url: "https://sample.invalid/order.png"
    }
  ]);
});

test("all locales use their own order-demo copy and fit quick-reply limits", (t) => {
  for (const locale of i18n.getLocales()) {
    i18n.setLocale(locale);
    const copy = require(`../locales/${locale}.json`).order;
    const [menu] = reply(t, { postback: { payload: "TRACK_ORDER" } });
    assert.equal(menu.text, copy.prompt);
    assert.deepEqual(
      menu.quick_replies.slice(0, 2).map(({ title }) => title),
      [copy.account, copy.search]
    );
    for (const { title } of menu.quick_replies.slice(0, 2)) {
      assert.ok(title.length > 0 && title.length <= 20, `${locale}: ${title}`);
    }
    const [notice, card] = reply(t, quickReply("LINK_ORDER"));
    const [numberPrompt] = reply(t, quickReply("SEARCH_ORDER"));
    assert.equal(notice.text, copy.dialog);
    assert.equal(numberPrompt.text, copy.number);
    assert.ok(numberPrompt.text.includes("12345"), locale);
    assert.equal(card.attachment.payload.elements[0].title, copy.status);
  }
});
