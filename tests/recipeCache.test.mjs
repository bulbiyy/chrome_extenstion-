import assert from "node:assert/strict";
import test from "node:test";
import {
  createRecipeCache,
  RECIPE_CACHE_MAX_AGE_MS,
} from "../src/background/recipeCache.js";

function createMemoryStorage() {
  const data = {};
  return {
    data,
    async get(key) {
      return { [key]: data[key] };
    },
    async set(values) {
      Object.assign(data, values);
    },
    async remove(key) {
      delete data[key];
    },
  };
}

const response = {
  ok: true,
  data: {
    isDish: true,
    confidence: 0.94,
    dishCount: 1,
    dishName: "Pad Thai",
    language: "th",
    recipe: { ingredients: ["noodles"], steps: ["Cook the noodles."] },
  },
};

test("returns only fresh, valid cached recipe data", async () => {
  const storage = createMemoryStorage();
  let currentTime = 10_000;
  const cache = createRecipeCache(storage, { now: () => currentTime });
  const request = { type: "text", text: "Pad Thai" };

  await cache.set("user-123", request, response);
  assert.deepEqual(await cache.get("user-123", request), response);

  currentTime += RECIPE_CACHE_MAX_AGE_MS;
  assert.equal(await cache.get("user-123", request), null);
  assert.deepEqual(storage.data, {});
});

test("isolates cache entries by user and lookup request", async () => {
  const storage = createMemoryStorage();
  const cache = createRecipeCache(storage);
  const request = { type: "text", text: "Pad Thai" };

  await cache.set("user-123", request, response);

  assert.equal(await cache.get("user-456", request), null);
  assert.equal(
    await cache.get("user-123", { type: "text", text: "Green curry" }),
    null,
  );
  assert.deepEqual(await cache.get("user-123", request), response);
});

test("discards malformed entries and refuses to cache unsuccessful responses", async () => {
  const storage = createMemoryStorage();
  const cache = createRecipeCache(storage);
  const request = { type: "text", text: "Pad Thai" };

  await cache.set("user-123", request, response);
  const key = Object.keys(storage.data)[0];
  storage.data[key].response = { ok: true, data: { isDish: true } };

  assert.equal(await cache.get("user-123", request), null);
  assert.equal(storage.data[key], undefined);
  await assert.rejects(cache.set("user-123", request, {
    ok: false,
    error: { code: "api_error" },
  }), { name: "TypeError" });
});
