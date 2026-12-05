/**
 * Copyright 2021-present, Facebook, Inc. All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 *
 * Messenger For Original Coast Clothing
 * https://developers.facebook.com/docs/messenger-platform/getting-started/sample-apps/original-coast-clothing
 */

"use strict";

// Imports dependencies
const config = require("./config"),
  fetch = require("node-fetch"),
  { URL, URLSearchParams } = require("url");

const SUBSCRIPTION_TIMEOUT_MS = 10000;

function logSubscriptionFailure(operation, category, response, graphError) {
  const details = [],
    status = response && response.status;
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    details.push(`HTTP ${status}`);
  }
  if (graphError && Number.isSafeInteger(graphError.code)) {
    details.push(`code ${graphError.code}`);
  }
  if (graphError && Number.isSafeInteger(graphError.error_subcode)) {
    details.push(`subcode ${graphError.error_subcode}`);
  }
  const suffix = details.length ? ` (${details.join(", ")})` : "";
  console.error(`Unable to confirm ${operation}: ${category}${suffix}.`);
}

async function confirmSubscription(url, options, operation) {
  const signal = AbortSignal.timeout(SUBSCRIPTION_TIMEOUT_MS);
  let response, result;
  try {
    response = await fetch(url, { ...options, signal });
    result = await response.json();
  } catch (error) {
    let category = "transport failure";
    if (signal.aborted) {
      category = "deadline exceeded";
    } else if (
      response &&
      error &&
      (error instanceof SyntaxError || error.type === "invalid-json")
    ) {
      category = "invalid JSON";
    }
    logSubscriptionFailure(operation, category, response);
    return false;
  }

  const graphError = result && result.error;
  if (response.ok && result && result.success === true && !graphError) {
    return true;
  }
  if (graphError) {
    logSubscriptionFailure(operation, "Graph error", response, graphError);
  } else {
    logSubscriptionFailure(
      operation,
      response.ok ? "unconfirmed result" : "HTTP failure",
      response
    );
  }
  return false;
}

module.exports = class GraphApi {
  static async callSendApi(requestBody) {
    let url = new URL(`${config.apiUrl}/me/messages`);
    url.search = new URLSearchParams({
      access_token: config.pageAccesToken
    });
    console.warn("Request body is\n" + JSON.stringify(requestBody));
    console.warn("Request body is\n" + JSON.stringify(requestBody));
    let response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody)
    });
    if (!response.ok) {
      console.warn(
        `Unable to call Send API: ${response.statusText}`,
        await response.json()
      );
    }
  }

  static async callMessengerProfileAPI(requestBody) {
    // Send the HTTP request to the Messenger Profile API

    console.log(`Setting Messenger Profile for app ${config.appId}`);
    let url = new URL(`${config.apiUrl}/me/messenger_profile`);
    url.search = new URLSearchParams({
      access_token: config.pageAccesToken
    });
    let response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody)
    });
    if (response.ok) {
      console.log(`Request sent.`);
    } else {
      console.warn(
        `Unable to callMessengerProfileAPI: ${response.statusText}`,
        await response.json()
      );
    }
  }

  static async callSubscriptionsAPI(customFields) {
    // Send the HTTP request to the Subscriptions Edge to configure your webhook
    // You can use the Graph API's /{app-id}/subscriptions edge to configure and
    // manage your app's Webhooks product
    // https://developers.facebook.com/docs/graph-api/webhooks/subscriptions-edge
    let fields =
      "messages, messaging_postbacks, messaging_optins, " +
      "message_deliveries, messaging_referrals";

    if (customFields !== undefined) {
      fields = fields + ", " + customFields;
    }

    let url = new URL(`${config.apiUrl}/${config.appId}/subscriptions`);
    url.search = new URLSearchParams({
      access_token: `${config.appId}|${config.appSecret}`,
      object: "page",
      callback_url: config.webhookUrl,
      verify_token: config.verifyToken,
      fields: fields,
      include_values: "true"
    });
    return confirmSubscription(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" }
      },
      "the app webhook subscription"
    );
  }

  static async callSubscribedApps(customFields) {
    // Send the HTTP request to subscribe an app for Webhooks for Pages
    // You can use the Graph API's /{page-id}/subscribed_apps edge to configure
    // and manage your pages subscriptions
    // https://developers.facebook.com/docs/graph-api/reference/page/subscribed_apps
    let fields =
      "messages, messaging_postbacks, messaging_optins, " +
      "message_deliveries, messaging_referrals";

    if (customFields !== undefined) {
      fields = fields + ", " + customFields;
    }

    let url = new URL(`${config.apiUrl}/${config.pageId}/subscribed_apps`);
    url.search = new URLSearchParams({
      access_token: config.pageAccesToken,
      subscribed_fields: fields
    });
    return confirmSubscription(
      url,
      { method: "POST" },
      "the Page webhook subscription"
    );
  }

  static async getUserProfile(senderIgsid) {
    // gender, locale and timezone need advanced User Profile access, so only
    // request them when the deployment says it has that access. Apps without
    // it still get first_name and last_name instead of a failed call.
    let profileFields = ["first_name", "last_name"];
    if (config.hasExtraUserFieldAccess) {
      profileFields.push("gender", "locale", "timezone");
    }
    let url = new URL(`${config.apiUrl}/${senderIgsid}`);
    url.search = new URLSearchParams({
      access_token: config.pageAccesToken,
      fields: profileFields.join(", ")
    });
    let response = await fetch(url);
    if (response.ok) {
      let userProfile = await response.json();
      return {
        firstName: userProfile.first_name,
        lastName: userProfile.last_name,
        gender: userProfile.gender,
        locale: userProfile.locale,
        timezone: userProfile.timezone
      };
    } else {
      console.warn(
        `Could not load profile for ${senderIgsid}: ${response.statusText}`,
        await response.json()
      );
      return null;
    }
  }

  static async getPersonaAPI() {
    // Send the POST request to the Personas API
    console.log(`Fetching personas for app ${config.appId}`);

    let url = new URL(`${config.apiUrl}/me/personas`);
    url.search = new URLSearchParams({
      access_token: config.pageAccesToken
    });
    let response = await fetch(url);
    if (response.ok) {
      let body = await response.json();
      return body.data;
    } else {
      console.warn(
        `Unable to fetch personas for ${config.appId}: ${response.statusText}`,
        await response.json()
      );
      return null;
    }
  }

  static async postPersonaAPI(name, profile_picture_url) {
    let requestBody = {
      name,
      profile_picture_url
    };
    console.log(`Creating a Persona for app ${config.appId}`);
    console.log({ requestBody });
    let url = new URL(`${config.apiUrl}/me/personas`);
    url.search = new URLSearchParams({
      access_token: config.pageAccesToken
    });
    let response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody)
    });
    if (response.ok) {
      console.log(`Request sent.`);
      let json = await response.json();
      return json.id;
    } else {
      console.error(
        `Unable to postPersonaAPI: ${response.statusText}`,
        await response.json()
      );
    }
  }

  static async callNLPConfigsAPI() {
    // Send the HTTP request to the Built-in NLP Configs API
    // https://developers.facebook.com/docs/graph-api/reference/page/nlp_configs/

    console.log(`Enable Built-in NLP for Page ${config.pageId}`);

    let url = new URL(`${config.apiUrl}/me/nlp_configs`);
    url.search = new URLSearchParams({
      access_token: config.pageAccesToken,
      nlp_enabled: true
    });
    let response = await fetch(url, {
      method: "POST"
    });
    if (response.ok) {
      console.log(`Request sent.`);
    } else {
      console.error(`Unable to activate built-in NLP: ${response.statusText}`);
    }
  }

  static async reportLeadSubmittedEvent(psid) {
    let url = new URL(`${config.apiUrl}/${config.appId}/page_activities`);
    url.search = new URLSearchParams({
      access_token: config.pageAccesToken
    });
    let requestBody = {
      custom_events: [
        {
          _eventName: "lead_submitted"
        }
      ],
      advertiser_tracking_enabled: 1,
      application_tracking_enabled: 1,
      page_id: config.pageId,
      page_scoped_user_id: psid,
      logging_source: "messenger_bot",
      logging_target: "page"
    };
    console.warn(
      "Request to " + url + "\nWith body:\n" + JSON.stringify(requestBody)
    );
    try {
      let response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody)
      });
      if (!response.ok) {
        console.warn(
          `Unable to call App Event API: ${response.statusText}`,
          await response.json()
        );
      }
    } catch (error) {
      console.error("Error while reporting lead submitted", error);
    }
  }
};
