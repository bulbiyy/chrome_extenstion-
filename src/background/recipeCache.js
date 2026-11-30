export const RECIPE_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const CACHE_KEY_PREFIX = "cooksRecipeCache:v1:";

function isRecipeResponse(response) {
  const data = response?.data;
  if (
    response?.ok !== true ||
    data === null ||
    typeof data !== "object" ||
    typeof data.isDish !== "boolean" ||
    !Number.isFinite(data.confidence) ||
    data.confidence < 0 ||
    data.confidence > 1 ||
    !Number.isInteger(data.dishCount) ||
    data.dishCount < 0 ||
    typeof data.language !== "string" ||
    !data.language.trim()
  ) {
    return false;
  }

  if (data.isDish) {
    return (
      data.dishCount === 1 &&
      typeof data.dishName === "string" &&
      Boolean(data.dishName.trim()) &&
      data.recipe !== null &&
      typeof data.recipe === "object" &&
      Array.isArray(data.recipe.ingredients) &&
      data.recipe.ingredients.every((item) => typeof item === "string") &&
      Array.isArray(data.recipe.steps) &&
      data.recipe.steps.every((step) => typeof step === "string")
    );
  }

  return data.dishName === null && data.recipe === null;
}

async function createCacheKey(userId, request) {
  if (typeof userId !== "string" || !userId.trim()) {
    throw new TypeError("A non-empty userId is required to scope recipe cache data.");
  }

  const serialized = JSON.stringify({
    userId: userId.trim(),
    request,
  });
  const bytes = new TextEncoder().encode(serialized);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${CACHE_KEY_PREFIX}${hash}`;
}

export function createRecipeCache(storage, {
  now = () => Date.now(),
  maxAgeMs = RECIPE_CACHE_MAX_AGE_MS,
} = {}) {
  if (!storage || typeof storage.get !== "function" ||
      typeof storage.set !== "function" || typeof storage.remove !== "function") {
    throw new TypeError("Recipe cache requires storage get, set, and remove methods.");
  }

  return {
    async get(userId, request) {
      const key = await createCacheKey(userId, request);
      const stored = await storage.get(key);
      const entry = stored[key];
      const currentTime = now();

      if (
        !entry ||
        !Number.isFinite(entry.cachedAt) ||
        entry.cachedAt > currentTime ||
        currentTime - entry.cachedAt >= maxAgeMs ||
        !isRecipeResponse(entry.response)
      ) {
        if (entry !== undefined) {
          await storage.remove(key);
        }
        return null;
      }

      return entry.response;
    },

    async set(userId, request, response) {
      if (!isRecipeResponse(response)) {
        throw new TypeError("Only validated successful recipe responses can be cached.");
      }

      const key = await createCacheKey(userId, request);
      await storage.set({
        [key]: {
          cachedAt: now(),
          response,
        },
      });
    },
  };
}
