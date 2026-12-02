import assert from "node:assert/strict";
import test from "node:test";
import {
  ANONYMOUS_USER,
  createUserSession,
} from "../src/background/userSession.js";

function createMemoryStorage(initial) {
  if (typeof initial === "undefined") {
    initial = {};
  }
  const data = Object.assign({}, initial);
  return {
    data,
    get: async function (keys) {
      const result = {};
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        result[key] = data[key];
      }
      return result;
    },
    set: async function (values) {
      Object.assign(data, values);
    },
    remove: async function (keys) {
      for (let index = 0; index < keys.length; index += 1) {
        const key = keys[index];
        delete data[key];
      }
    },
  };
}

test("Google sign-in saves the profile and session marker", async function () {
  const memoryStorage = createMemoryStorage();
  const userSession = createUserSession(memoryStorage);
  const googleProfile = {
    provider: "google",
    userId: "user-123",
    email: "ada@example.com",
    name: "Ada",
    picture: null,
  };

  const signedInProfile = await userSession.signIn(googleProfile);

  assert.equal(signedInProfile.provider, "google");
  assert.equal(signedInProfile.userId, "user-123");
  assert.equal(signedInProfile.email, "ada@example.com");
  assert.equal(signedInProfile.name, "Ada");
  assert.equal(memoryStorage.data.userProfile.userId, "user-123");
  assert.equal(memoryStorage.data.sessionMarker, true);
  assert.equal(await userSession.getCurrentUser(), "user-123");

  const currentProfile = await userSession.getCurrentProfile();
  assert.equal(currentProfile.userId, "user-123");
  assert.equal(currentProfile.email, "ada@example.com");
});

test("uses an anonymous user when there is no Google session", async function () {
  const userSession = createUserSession(createMemoryStorage({
    userProfile: {
      userId: "stale-user",
      email: "person@example.com",
      name: "Person",
    },
    sessionMarker: true,
  }));

  assert.equal(await userSession.getCurrentUser(), ANONYMOUS_USER);
  assert.equal(await userSession.getCurrentProfile(), null);
});

test("sign-out clears session data but keeps saved recipes", async function () {
  const memoryStorage = createMemoryStorage({
    userProfile: {
      provider: "google",
      userId: "user-123",
      email: "ada@example.com",
      name: "Ada",
      picture: null,
    },
    sessionMarker: true,
    selectedText: "Pad Thai",
    recipeResponse: { ok: true },
    "cooksSavedRecipes:user-123": [{ dishName: "Pad Thai" }],
  });
  const userSession = createUserSession(memoryStorage);

  await userSession.signOut();

  assert.equal(Object.keys(memoryStorage.data).length, 1);
  assert.equal(
    memoryStorage.data["cooksSavedRecipes:user-123"][0].dishName,
    "Pad Thai",
  );
  assert.equal(await userSession.getCurrentUser(), ANONYMOUS_USER);
});

test("sign-in rejects a profile without a user ID", async function () {
  const userSession = createUserSession(createMemoryStorage());

  await assert.rejects(
    userSession.signIn({
      provider: "google",
      email: "ada@example.com",
      name: "Ada",
    }),
    { name: "TypeError" },
  );
});

test("sign-in rejects a profile that is not from Google", async function () {
  const userSession = createUserSession(createMemoryStorage());

  await assert.rejects(
    userSession.signIn({
      userId: "ada@example.com",
      email: "ada@example.com",
      name: "Ada",
    }),
    { name: "TypeError" },
  );
});
