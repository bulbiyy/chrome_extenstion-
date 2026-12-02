import { GEMINI_API_KEY } from "./config.js";
import { createGeminiClient } from "./src/background/geminiClient.js";
import { createIdentityClient } from "./src/background/identityClient.js";
import { createRecipeCache } from "./src/background/recipeCache.js";
import { createUserSession } from "./src/background/userSession.js";
import "./background.js";

globalThis.geminiClientReady = Promise.resolve(
  createGeminiClient({ apiKey: GEMINI_API_KEY }),
);
globalThis.identityClient = createIdentityClient();
globalThis.userSession = createUserSession(chrome.storage.local);
globalThis.recipeCache = createRecipeCache(chrome.storage.local);
globalThis.detectDishFromText = async function (selectedText) {
  const detect = await globalThis.geminiClientReady;
  return detect(selectedText);
};
globalThis.detectDishFromImage = async function (imageRequest) {
  const detect = await globalThis.geminiClientReady;
  if (detect.detectDishFromImage) {
    return detect.detectDishFromImage(imageRequest);
  }
  return detect(imageRequest);
};
