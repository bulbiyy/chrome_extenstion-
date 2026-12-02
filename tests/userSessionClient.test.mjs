import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../user-session.js", import.meta.url), "utf8");

function createSessionClient(responder) {
  const requests = [];
  const context = vm.createContext({
    chrome: {
      runtime: {
        sendMessage: async function (request) {
          requests.push(request);
          return responder(request);
        },
      },
    },
  });
  vm.runInContext(source, context, { filename: "user-session.js" });
  return { client: context.CooksUserSession, requests };
}

test("sends a Google sign-in request and returns its profile", async function () {
  const profile = {
    provider: "google",
    userId: "google-user-123",
    email: "person@example.com",
    name: "Example Person",
    picture: null,
  };
  const sessionClient = createSessionClient(function () {
    return {
      type: "COOKS_USER_SESSION_RESULT",
      payload: { profile: profile },
    };
  });
  const client = sessionClient.client;
  const requests = sessionClient.requests;

  const signedInProfile = await client.signIn();
  assert.equal(signedInProfile.userId, profile.userId);
  assert.equal(signedInProfile.email, profile.email);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].type, "COOKS_SIGN_IN");
});

test("enables Chrome Identity and initializes the Google client in the worker", async function () {
  const manifest = JSON.parse(
    await readFile(new URL("../manifest.json", import.meta.url), "utf8"),
  );
  const serviceWorker = await readFile(
    new URL("../service-worker.js", import.meta.url),
    "utf8",
  );

  assert.ok(manifest.permissions.includes("identity"));
  assert.match(serviceWorker, /createIdentityClient/);
  assert.match(serviceWorker, /globalThis\.identityClient/);
});

test("returns the current Google profile from the background session", async function () {
  const profile = {
    provider: "google",
    userId: "google-user-123",
    email: "person@example.com",
    name: "Example Person",
    picture: null,
  };
  const sessionClient = createSessionClient(function () {
    return {
      type: "COOKS_USER_SESSION_RESULT",
      payload: { userId: profile.userId, profile: profile },
    };
  });
  const client = sessionClient.client;
  const requests = sessionClient.requests;

  const currentProfile = await client.getCurrentProfile();
  assert.equal(currentProfile.userId, profile.userId);
  assert.equal(currentProfile.email, profile.email);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].type, "COOKS_GET_CURRENT_USER");
});

test("preserves Google authentication errors returned by the background", async function () {
  const sessionClient = createSessionClient(function () {
    return {
      type: "COOKS_USER_SESSION_RESULT",
      error: {
        code: "auth_cancelled",
        message: "Google sign-in was canceled.",
      },
    };
  });
  const client = sessionClient.client;

  await assert.rejects(client.signIn(), function (error) {
    assert.equal(error.code, "auth_cancelled");
    assert.equal(error.message, "Google sign-in was canceled.");
    return true;
  });
});
