import assert from "node:assert/strict";
import test from "node:test";
import { createUserSession, ANONYMOUS_USER } from "../src/background/userSession.js";

function createMemoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(keys) {
      return Object.fromEntries(keys.map((key) => [key, data[key]]));
    },
    async set(values) {
      Object.assign(data, values);
    },
    async remove(keys) {
      for (const key of keys) {
        delete data[key];
      }
    },
  };
}

test("sign-in persists the user profile and session marker", async () => {
  const storage = createMemoryStorage();
  const session = createUserSession(storage);
  const profile = {
    provider: "google",
    userId: "user-123",
    email: "ada@example.com",
    name: "Ada",
    picture: null,
  };

  const result = await session.signIn(profile);

  assert.deepEqual(result, profile);
  assert.deepEqual(storage.data, {
    userProfile: profile,
    sessionMarker: true,
  });
  assert.equal(await session.getCurrentUser(), "user-123");
  assert.deepEqual(await session.getCurrentProfile(), profile);
});

test("returns anonymous if no Google profile session exists", async () => {
  const session = createUserSession(createMemoryStorage({
    userProfile: {
      userId: "stale-user",
      email: "person@example.com",
      name: "Person",
    },
    sessionMarker: true,
  }));

  assert.equal(await session.getCurrentUser(), ANONYMOUS_USER);
  assert.equal(await session.getCurrentProfile(), null);
});

test("sign-out clears session data and preserves saved recipes", async () => {
  const storage = createMemoryStorage({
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
  const session = createUserSession(storage);

  await session.signOut();

  assert.deepEqual(storage.data, {
    "cooksSavedRecipes:user-123": [{ dishName: "Pad Thai" }],
  });
  assert.equal(await session.getCurrentUser(), ANONYMOUS_USER);
});

test("sign-in rejects profiles without a non-empty userId", async () => {
  const session = createUserSession(createMemoryStorage());

  await assert.rejects(
    session.signIn({
      provider: "google",
      email: "ada@example.com",
      name: "Ada",
    }),
    { name: "TypeError" },
  );
});

test("sign-in rejects local-account profiles", async () => {
  const session = createUserSession(createMemoryStorage());

  await assert.rejects(
    session.signIn({
      userId: "ada@example.com",
      email: "ada@example.com",
      name: "Ada",
    }),
    { name: "TypeError" },
  );
});
