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
        async sendMessage(request) {
          requests.push(request);
          return responder(request);
        },
      },
    },
  });
  vm.runInContext(source, context, { filename: "user-session.js" });
  return { client: context.CooksUserSession, requests };
}

test("sends a Google sign-in request and returns its profile", async () => {
  const profile = {
    provider: "google",
    userId: "google-user-123",
    email: "person@example.com",
    name: "Example Person",
    picture: null,
  };
  const { client, requests } = createSessionClient(() => ({
    type: "COOKS_USER_SESSION_RESULT",
    payload: { profile },
  }));

  assert.deepEqual(await client.signIn(), profile);
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [{ type: "COOKS_SIGN_IN" }]);
});

test("enables Chrome Identity and initializes the Google client in the worker", async () => {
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

test("returns the current Google profile from the background session", async () => {
  const profile = {
    provider: "google",
    userId: "google-user-123",
    email: "person@example.com",
    name: "Example Person",
    picture: null,
  };
  const { client, requests } = createSessionClient(() => ({
    type: "COOKS_USER_SESSION_RESULT",
    payload: { userId: profile.userId, profile },
  }));

  assert.deepEqual(await client.getCurrentProfile(), profile);
  assert.deepEqual(
    JSON.parse(JSON.stringify(requests)),
    [{ type: "COOKS_GET_CURRENT_USER" }],
  );
});

test("preserves Google authentication errors returned by the background", async () => {
  const { client } = createSessionClient(() => ({
    type: "COOKS_USER_SESSION_RESULT",
    error: {
      code: "auth_cancelled",
      message: "Google sign-in was canceled.",
    },
  }));

  await assert.rejects(client.signIn(), (error) => {
    assert.equal(error.code, "auth_cancelled");
    assert.equal(error.message, "Google sign-in was canceled.");
    return true;
  });
});
