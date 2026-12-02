import assert from "node:assert/strict";
import test from "node:test";
import { createIdentityClient } from "../src/background/identityClient.js";

function makeIdentityApi(tokenResult) {
  if (typeof tokenResult === "undefined") {
    tokenResult = { token: "test-access-token" };
  }
  return {
    getAuthToken: async function () {
      return tokenResult;
    },
    clearAllCachedAuthTokens: async function () {},
  };
}

function makeProfileResponse(profile, ok) {
  if (typeof ok === "undefined") {
    ok = true;
  }
  return {
    ok: ok,
    json: async function () {
      return profile;
    },
  };
}

test("signs in and returns a valid Google profile", async function () {
  let request;
  const client = createIdentityClient({
    identityApi: makeIdentityApi(),
    fetchImpl: async function (url, options) {
      request = { url: url, options: options };
      return makeProfileResponse({
        sub: "google-user-123",
        email: "person@example.com",
        name: "Example Person",
        picture: "https://example.com/avatar.png",
      });
    },
  });

  const result = await client.signIn();

  assert.equal(result.ok, true);
  assert.equal(result.data.id, "google-user-123");
  assert.equal(result.data.email, "person@example.com");
  assert.equal(result.data.name, "Example Person");
  assert.equal(result.data.picture, "https://example.com/avatar.png");
  assert.equal(
    request.url,
    "https://www.googleapis.com/oauth2/v3/userinfo",
  );
  assert.equal(
    request.options.headers.Authorization,
    "Bearer test-access-token",
  );
});

test("accepts the older string token result", async function () {
  let authorization;
  const client = createIdentityClient({
    identityApi: makeIdentityApi("legacy-token"),
    fetchImpl: async function (_url, options) {
      authorization = options.headers.Authorization;
      return makeProfileResponse({
        sub: "user",
        email: "person@example.com",
        name: "Person",
      });
    },
  });

  const result = await client.signIn();

  assert.equal(result.ok, true);
  assert.equal(result.data.picture, null);
  assert.equal(authorization, "Bearer legacy-token");
});

test("shows a clear error when the user cancels sign-in", async function () {
  const client = createIdentityClient({
    identityApi: {
      getAuthToken: async function () {
        throw new Error("The user did not approve access.");
      },
    },
    fetchImpl: async function () {
      throw new Error("Fetch must not run.");
    },
  });

  const result = await client.signIn();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "auth_cancelled");
  assert.equal(result.error.message, "Google sign-in was canceled.");
});

test("shows an error when Google cannot provide a token", async function () {
  const client = createIdentityClient({
    identityApi: {
      getAuthToken: async function () {
        throw new Error("OAuth configuration is invalid.");
      },
    },
    fetchImpl: async function () {
      throw new Error("Fetch must not run.");
    },
  });

  assert.equal((await client.signIn()).error.code, "auth_error");
});

test("shows an error when Google rejects the profile request", async function () {
  const client = createIdentityClient({
    identityApi: makeIdentityApi(),
    fetchImpl: async function () {
      return makeProfileResponse(null, false);
    },
  });

  assert.equal((await client.signIn()).error.code, "profile_error");
});

test("shows an error when the profile request fails", async function () {
  const client = createIdentityClient({
    identityApi: makeIdentityApi(),
    fetchImpl: async function () {
      throw new Error("Network unavailable.");
    },
  });

  assert.equal((await client.signIn()).error.code, "profile_error");
});

test("rejects an invalid Google profile", async function () {
  const client = createIdentityClient({
    identityApi: makeIdentityApi(),
    fetchImpl: async function () {
      return makeProfileResponse({
        sub: "google-user-123",
        email: "person@example.com",
        name: "",
      });
    },
  });

  assert.equal((await client.signIn()).error.code, "bad_response");
});

test("shows an error if Chrome Identity is unavailable", async function () {
  const client = createIdentityClient({
    identityApi: undefined,
    fetchImpl: async function () {
      throw new Error("Fetch must not run.");
    },
  });

  assert.equal((await client.signIn()).error.code, "auth_error");
});

test("clears saved Google tokens when signing out", async function () {
  let clearCalls = 0;
  const client = createIdentityClient({
    identityApi: {
      getAuthToken: async function () {
        return { token: "test-access-token" };
      },
      clearAllCachedAuthTokens: async function () {
        clearCalls += 1;
      },
    },
  });

  const result = await client.signOut();
  assert.equal(result.ok, true);
  assert.equal(clearCalls, 1);
});

test("shows an error if Google tokens cannot be cleared", async function () {
  const client = createIdentityClient({
    identityApi: {
      getAuthToken: async function () {
        return { token: "test-access-token" };
      },
      clearAllCachedAuthTokens: async function () {
        throw new Error("Identity service unavailable.");
      },
    },
  });

  const result = await client.signOut();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "auth_error");
  assert.equal(
    result.error.message,
    "Could not clear the Google sign-in session.",
  );
});
