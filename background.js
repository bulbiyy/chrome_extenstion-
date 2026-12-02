const IMAGE_MENU_ID = "use-image-in-dishfind";
const TEXT_MENU_ID = "use-text-in-dishfind";

function lookupError(code, message) {
  return { ok: false, error: { code: code, message: message } };
}

function isValidFavoriteDish(data) {
  return Boolean(
    data &&
    data.isDish === true &&
    typeof data.dishName === "string" &&
    data.dishName.trim() &&
    Number.isFinite(data.confidence) &&
    data.confidence >= 0.75 &&
    data.confidence <= 1 &&
    data.recipe &&
    Array.isArray(data.recipe.ingredients) &&
    data.recipe.ingredients.length > 0 &&
    data.recipe.ingredients.every(function (item) {
      return typeof item === "string" && item.trim();
    }) &&
    Array.isArray(data.recipe.steps) &&
    data.recipe.steps.length > 0 &&
    data.recipe.steps.every(function (step) {
      return typeof step === "string" && step.trim();
    })
  );
}

function isSameFavoriteRecipe(savedRecipe, dishData) {
  return savedRecipe &&
    typeof savedRecipe.dishName === "string" &&
    savedRecipe.dishName.trim().toLocaleLowerCase() ===
      dishData.dishName.trim().toLocaleLowerCase() &&
    savedRecipe.recipe &&
    Array.isArray(savedRecipe.recipe.steps) &&
    savedRecipe.recipe.steps.join("").length === dishData.recipe.steps.join("").length;
}

async function handleFavoriteMessage(message) {
  const session = globalThis.userSession;
  if (!session || typeof session.getCurrentProfile !== "function") {
    const error = new Error("The user session service is unavailable.");
    error.code = "session_error";
    throw error;
  }

  const profile = await session.getCurrentProfile();
  if (!profile) {
    if (message.type === "COOKS_GET_FAVORITE_STATE") {
      return { authenticated: false, isFavorite: false };
    }
    const error = new Error("Sign in with Google to save favorites.");
    error.code = "auth_required";
    throw error;
  }

  const dishData = message.payload && message.payload.dishData;
  if (!isValidFavoriteDish(dishData)) {
    const error = new Error("Only a valid recipe can be added to favorites.");
    error.code = "bad_input";
    throw error;
  }

  const storageKey = `cooksSavedRecipes:${encodeURIComponent(profile.userId)}`;
  const stored = await chrome.storage.local.get(storageKey);
  const savedRecipes = Array.isArray(stored[storageKey]) ? stored[storageKey] : [];
  let existingRecipe = null;
  for (let index = 0; index < savedRecipes.length; index += 1) {
    if (isSameFavoriteRecipe(savedRecipes[index], dishData)) {
      existingRecipe = savedRecipes[index];
      break;
    }
  }

  if (message.type === "COOKS_GET_FAVORITE_STATE") {
    return { authenticated: true, isFavorite: Boolean(existingRecipe) };
  }

  let updatedRecipes = [];
  if (existingRecipe) {
    for (let index = 0; index < savedRecipes.length; index += 1) {
      if (!isSameFavoriteRecipe(savedRecipes[index], dishData)) {
        updatedRecipes.push(savedRecipes[index]);
      }
    }
  } else {
    updatedRecipes = savedRecipes.slice();
    const recipeToSave = Object.assign({}, dishData);
    recipeToSave.savedImage = message.payload && typeof message.payload.imageUrl === "string"
      ? message.payload.imageUrl
      : "";
    recipeToSave.savedAt = new Date().toISOString();
    updatedRecipes.push(recipeToSave);
  }
  await chrome.storage.local.set({ [storageKey]: updatedRecipes });
  return { authenticated: true, isFavorite: existingRecipe === null };
}

async function getRecipeCacheScope() {
  const cache = globalThis.recipeCache;
  if (!cache) return null;

  const session = globalThis.userSession;
  if (!session || typeof session.getCurrentUser !== "function") {
    throw new Error("The user session service is unavailable for recipe caching.");
  }

  const userId = await session.getCurrentUser();
  if (typeof userId !== "string" || !userId.trim()) {
    throw new Error("The current user could not be determined for recipe caching.");
  }
  const normalizedUserId = userId.trim();
  if (normalizedUserId === "anonymous") return null;
  return { cache: cache, userId: normalizedUserId };
}

async function readCachedRecipe(scope, request) {
  if (!scope) return null;
  try {
    return await scope.cache.get(scope.userId, request);
  } catch (error) {
    console.error("Could not read the recipe cache:", error);
    return null;
  }
}

async function writeCachedRecipe(scope, request, response) {
  if (!scope) return;
  try {
    await scope.cache.set(scope.userId, request, response);
  } catch (error) {
    console.error("Could not write the recipe cache:", error);
  }
}

async function processTextSelection(selectedText) {
  try {
    await chrome.storage.local.set({
      selectedText: selectedText,
      selectedImageUrl: "",
      recipeResponse: null
    });
    const request = { type: "text", text: selectedText };
    const scope = await getRecipeCacheScope();
    const cachedResponse = await readCachedRecipe(scope, request);
    if (cachedResponse) {
      await chrome.storage.local.set({ recipeResponse: cachedResponse });
      return cachedResponse;
    }

    const clientReady = globalThis.geminiClientReady;
    if (!clientReady) {
      throw new Error("Gemini text detection did not initialize. Check the service worker console.");
    }
    const detectDishFromText = await clientReady;
    if (typeof detectDishFromText !== "function") {
      throw new Error("Gemini text detection failed to load. Check config.js and the service worker console.");
    }
    const result = await detectDishFromText(selectedText);
    await chrome.storage.local.set({ recipeResponse: result });
    await writeCachedRecipe(scope, request, result);
    return result;
  } catch (error) {
    console.error("Couldn't process the selected text:", error);
    const recipeResponse = lookupError(
      "client_unavailable",
      error.message || "Couldn't process the selected text."
    );
    await chrome.storage.local.set({ recipeResponse: recipeResponse });
    return recipeResponse;
  }
}

async function processImageSelection(imageRequest) {
  const imageUrl = imageRequest.imageUrl;
  const altText = imageRequest.altText || "";
  const pageUrl = imageRequest.pageUrl || "";
  const imageWidth = imageRequest.imageWidth;
  const imageHeight = imageRequest.imageHeight;
  const imagePermissionGranted = imageRequest.imagePermissionGranted !== false;

  try {
    await chrome.storage.local.set({
      selectedText: "",
      selectedImageUrl: imageUrl,
      recipeResponse: null
    });
    if (!imagePermissionGranted) {
      const permissionError = {
        ok: false,
        error: {
          code: "permission_denied",
          message: "Allow Cooks to access this image's website to identify it."
        }
      };
      await chrome.storage.local.set({ recipeResponse: permissionError });
      return permissionError;
    }
    const request = {
      type: "image",
      imageUrl: imageUrl,
      altText: altText,
      pageUrl: pageUrl,
      imageWidth: imageWidth,
      imageHeight: imageHeight,
    };
    const scope = await getRecipeCacheScope();
    const cachedResponse = await readCachedRecipe(scope, request);
    if (cachedResponse) {
      await chrome.storage.local.set({ recipeResponse: cachedResponse });
      return cachedResponse;
    }

    const clientReady = globalThis.geminiClientReady;
    if (!clientReady) {
      throw new Error("Gemini image detection did not initialize. Check the service worker console.");
    }
    const detect = await clientReady;
    let detector = globalThis.detectDishFromImage;
    if (detect && typeof detect.detectDishFromImage === "function") {
      detector = detect.detectDishFromImage;
    }
    if (typeof detector !== "function") {
      throw new Error("Gemini image detection failed to load. Check config.js and the service worker console.");
    }
    const result = await detector({
      imageUrl: imageUrl,
      altText: altText,
      pageUrl: pageUrl,
      imageWidth: imageWidth,
      imageHeight: imageHeight,
    });
    await chrome.storage.local.set({ recipeResponse: result });
    await writeCachedRecipe(scope, request, result);
    return result;
  } catch (error) {
    console.error("Couldn't process the selected image:", error);
    const recipeResponse = lookupError(
      "client_unavailable",
      error.message || "Couldn't process the selected image."
    );
    await chrome.storage.local.set({ recipeResponse: recipeResponse });
    return recipeResponse;
  }
}

// Register context-menu actions
chrome.runtime.onInstalled.addListener(function () {
  chrome.contextMenus.removeAll(function () {
    if (chrome.runtime.lastError) {
      console.error("Could not reset Cooks' context menu:", chrome.runtime.lastError.message);
      return;
    }
 
    chrome.contextMenus.create(
      {
        id: IMAGE_MENU_ID,
        title: "Use image in Cooks",
        contexts: ["image"]
      },
      function () {
        if (chrome.runtime.lastError) {
          console.error("Could not create Cooks' context menu:", chrome.runtime.lastError.message);
        }
      }
    );
 
    chrome.contextMenus.create(
      {
        id: TEXT_MENU_ID,
        title: "Use selected text in Cooks",
        contexts: ["selection"]
      },
      function () {
        if (chrome.runtime.lastError) {
          console.error("Could not create Cooks' text menu:", chrome.runtime.lastError.message);
        }
      }
    );
  });
});

chrome.contextMenus.onClicked.addListener(function (info, tab) {
  if (info.menuItemId !== IMAGE_MENU_ID && info.menuItemId !== TEXT_MENU_ID) {
    return;
  }
 
  if (!tab || typeof tab.windowId !== "number") {
    console.error("Could not determine which browser window to open Cooks in.");
    return;
  }
 
  let selectionType;
  let fallbackText;
  let fallbackImageUrl;
  let imagePermissionPromise = Promise.resolve(true);
  if (info.menuItemId === IMAGE_MENU_ID) {
    if (!info.srcUrl) {
      return;
    }
 
    let imageUrl;
    try {
      imageUrl = new URL(info.srcUrl);
    } catch (error) {
      console.error("The selected image URL is invalid:", error);
      return;
    }
 
    if (imageUrl.protocol !== "http:" && imageUrl.protocol !== "https:") {
      console.error("Cooks can only use images with HTTP or HTTPS URLs.");
      return;
    }

    selectionType = "image";
    fallbackImageUrl = imageUrl.href;
    if (chrome.permissions && typeof chrome.permissions.request === "function") {
      try {
        imagePermissionPromise = requestImagePermission(imageUrl.origin);
      } catch (error) {
        console.error("Could not request access to the selected image host:", error);
        imagePermissionPromise = Promise.resolve(false);
      }
    } else {
      console.error("The permissions API is unavailable; image access cannot be requested.");
      imagePermissionPromise = Promise.resolve(false);
    }
  } else {
    fallbackText = info.selectionText ? info.selectionText.trim() : "";
    if (!fallbackText) {
      return;
    }

    selectionType = "text";
  }

  if (typeof tab.id !== "number") {
    console.error("Could not determine which tab sent the selection.");
    return;
  }

  async function getSelectedImageDetails() {
    const frameId = typeof info.frameId === "number" ? info.frameId : 0;
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [frameId] },
      args: [fallbackImageUrl],
      func: function (imageUrl) {
        function normalizeUrl(value) {
          try {
            return new URL(value, document.baseURI).href;
          } catch {
            return null;
          }
        }
        const selectedUrl = normalizeUrl(imageUrl);
        let selectedImage = null;
        for (let index = 0; index < document.images.length; index += 1) {
          const image = document.images[index];
          if (
            normalizeUrl(image.currentSrc || image.src) === selectedUrl ||
            normalizeUrl(image.src) === selectedUrl
          ) {
            selectedImage = image;
            break;
          }
        }

        if (!selectedImage) {
          return null;
        }
        return {
          altText: selectedImage.alt || "",
          imageWidth: selectedImage.naturalWidth,
          imageHeight: selectedImage.naturalHeight,
        };
      },
    });
    if (results && results[0] && results[0].result) {
      return results[0].result;
    }
    return null;
  }

  async function sendLookupToTab() {
    try {
      const lookupInputs = await Promise.all([
        selectionType === "image" ? getSelectedImageDetails() : Promise.resolve(null),
        imagePermissionPromise,
      ]);
      const imageDetails = lookupInputs[0];
      const imagePermissionGranted = lookupInputs[1];
      const frameId = typeof info.frameId === "number" ? info.frameId : 0;
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [frameId] },
        files: ["render-recipe.js", "shadow-card.js", "lookup.js"],
      });
      await chrome.tabs.sendMessage(tab.id, {
        type: "COOKS_SHOW_LOOKUP",
        payload: {
          selectionType: selectionType,
          fallbackText: fallbackText,
          fallbackImageUrl: fallbackImageUrl,
          fallbackImageDetails: imageDetails,
          imagePermissionGranted: imagePermissionGranted,
        },
      }, { frameId: frameId });
    } catch (error) {
      console.error(
        "Could not show the Cooks card. This page may not allow extension scripts:",
        error,
      );
    }
  }
  sendLookupToTab();
});

async function requestImagePermission(origin) {
  try {
    return await chrome.permissions.request({
      origins: [origin + "/*"],
    });
  } catch (error) {
    console.error("Could not request access to the selected image host:", error);
    return false;
  }
}
 
chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (sender.id !== chrome.runtime.id) {
    return;
  }

  if (
    message &&
    (message.type === "COOKS_GET_FAVORITE_STATE" ||
      message.type === "COOKS_TOGGLE_FAVORITE")
  ) {
    if (!sender.tab) {
      sendResponse({
        type: "COOKS_FAVORITE_RESULT",
        error: { code: "forbidden", message: "Favorite actions are only available from a page recipe card." },
      });
      return;
    }

    async function sendFavoriteResult() {
      try {
        const payload = await handleFavoriteMessage(message);
        sendResponse({ type: "COOKS_FAVORITE_RESULT", payload: payload });
      } catch (error) {
        if (error.code !== "auth_required") {
          console.error("Couldn't update this recipe's favorites:", error);
        }
        sendResponse({
          type: "COOKS_FAVORITE_RESULT",
          error: {
            code: error.code || "favorite_error",
            message: error.message || "Couldn't update recipe favorites.",
          },
        });
      }
    }
    sendFavoriteResult();
    return true;
  }

  if (
    message &&
    (message.type === "COOKS_SIGN_IN" ||
      message.type === "COOKS_GET_CURRENT_USER" ||
      message.type === "COOKS_SIGN_OUT")
  ) {
    if (sender.tab) {
      sendResponse({
        type: "COOKS_USER_SESSION_RESULT",
        error: { message: "User session actions are only available to extension pages." }
      });
      return;
    }

    const session = globalThis.userSession;
    if (!session) {
      sendResponse({
        type: "COOKS_USER_SESSION_RESULT",
        error: { message: "The user session service is unavailable." }
      });
      return;
    }

    const identityClient = globalThis.identityClient;
    async function handleSessionRequest() {
      if (message.type === "COOKS_SIGN_IN") {
        if (!identityClient || typeof identityClient.signIn !== "function") {
          const error = new Error("Google sign-in is unavailable.");
          error.code = "auth_error";
          throw error;
        }

        const identityResult = await identityClient.signIn();
        if (!identityResult || identityResult.ok !== true) {
          let messageText = "Google sign-in failed.";
          let errorCode = "auth_error";
          if (identityResult && identityResult.error) {
            if (identityResult.error.message) {
              messageText = identityResult.error.message;
            }
            if (identityResult.error.code) {
              errorCode = identityResult.error.code;
            }
          }
          const error = new Error(messageText);
          error.code = errorCode;
          throw error;
        }

        const googleProfile = identityResult.data;
        const profile = await session.signIn({
          provider: "google",
          userId: googleProfile.id,
          email: googleProfile.email,
          name: googleProfile.name,
          picture: googleProfile.picture,
        });
        return { profile: profile, userId: profile.userId };
      }

      if (message.type === "COOKS_GET_CURRENT_USER") {
        const profile = await session.getCurrentProfile();
        return {
          userId: profile && profile.userId ? profile.userId : "anonymous",
          profile: profile,
        };
      }

      await session.signOut();
      if (!identityClient || typeof identityClient.signOut !== "function") {
        const error = new Error("The local session ended, but Google sign-out is unavailable.");
        error.code = "auth_error";
        throw error;
      }

      const signOutResult = await identityClient.signOut();
      if (!signOutResult || signOutResult.ok !== true) {
        let messageText = "Couldn't clear the Google sign-in session.";
        let errorCode = "auth_error";
        if (signOutResult && signOutResult.error) {
          if (signOutResult.error.message) {
            messageText = signOutResult.error.message;
          }
          if (signOutResult.error.code) {
            errorCode = signOutResult.error.code;
          }
        }
        const error = new Error(messageText);
        error.code = errorCode;
        throw error;
      }
      return {};
    }

    async function sendSessionResult() {
      try {
        const payload = await handleSessionRequest();
        sendResponse({
          type: "COOKS_USER_SESSION_RESULT",
          payload: payload,
        });
      } catch (error) {
        console.error("Couldn't complete the Google sign-in request:", error);
        sendResponse({
          type: "COOKS_USER_SESSION_RESULT",
          error: {
            code: error.code || "session_error",
            message: error.message || "The sign-in request failed.",
          }
        });
      }
    }
    sendSessionResult();
    return true;
  }

  if (!sender.tab) {
    return;
  }
 
  if (message && message.type === "COOKS_SELECTION_ERROR") {
    const payload = message.payload || {};
    const selectionType = payload.selectionType;
    const selectionValue = payload.selectionValue;
    const errorMessage = payload.message;
    if (
      (selectionType !== "text" && selectionType !== "image") ||
      typeof errorMessage !== "string" ||
      !errorMessage
    ) {
      sendResponse({
        type: "COOKS_ERROR",
        payload: lookupError("bad_input", "The selection could not be processed.")
      });
      return;
    }
 
    const recipeResponse = lookupError("selection_error", errorMessage);
    let savedText = "";
    let savedImageUrl = "";
    if (selectionType === "text" && typeof selectionValue === "string") {
      savedText = selectionValue;
    }
    if (selectionType === "image" && typeof selectionValue === "string") {
      savedImageUrl = selectionValue;
    }

    async function saveSelectionError() {
      try {
        await chrome.storage.local.set({
          selectedText: savedText,
          selectedImageUrl: savedImageUrl,
          recipeResponse: recipeResponse,
        });
        sendResponse({
          type: "COOKS_ERROR",
          payload: recipeResponse,
        });
      } catch (error) {
        console.error("Could not save the selection processing error:", error);
        sendResponse({
          type: "COOKS_ERROR",
          payload: lookupError(
            "client_unavailable",
            "Could not save the selection processing error."
          )
        });
      }
    }
    saveSelectionError();
    return true;
  }
 
  if (message && message.type === "IDENTIFY_DISH_FROM_TEXT") {
    const text = message.payload ? message.payload.text : null;
    if (typeof text !== "string" || !text.trim()) {
      sendResponse({
        type: "COOKS_ERROR",
        payload: lookupError("bad_input", "The text selection is empty.")
      });
      return;
    }
 
    const selectedText = text.trim();
    async function sendTextResult() {
      try {
        const result = await processTextSelection(selectedText);
        sendResponse({
          type: "COOKS_RECIPE_RESULT",
          payload: result,
        });
      } catch (error) {
        console.error("Couldn't save the selected-text error:", error);
        sendResponse({
          type: "COOKS_ERROR",
          payload: lookupError(
            "client_unavailable",
            "Couldn't process the selection or save its error.",
          ),
        });
      }
    }
    sendTextResult();
    return true;
  }
 
  if (message && message.type === "IDENTIFY_DISH_FROM_IMAGE") {
    const payload = message.payload || {};
    const imageUrl = payload.imageUrl;
    const altText = payload.altText;
    const pageUrl = payload.pageUrl;
    const imageWidth = payload.imageWidth;
    const imageHeight = payload.imageHeight;
    const imagePermissionGranted = payload.imagePermissionGranted;
    if (typeof imageUrl !== "string" || !imageUrl) {
      sendResponse({
        type: "COOKS_ERROR",
        payload: lookupError("bad_input", "The image URL is missing.")
      });
      return;
    }

    async function sendImageResult() {
      try {
        const result = await processImageSelection({
          imageUrl: imageUrl,
          altText: altText,
          pageUrl: pageUrl,
          imageWidth: imageWidth,
          imageHeight: imageHeight,
          imagePermissionGranted: imagePermissionGranted,
        });
        sendResponse({
          type: result && result.ok ? "COOKS_RECIPE_RESULT" : "COOKS_ERROR",
          payload: result,
        });
      } catch (error) {
        console.error("Could not save the selected image:", error);
        sendResponse({
          type: "COOKS_ERROR",
          payload: lookupError(
            "client_unavailable",
            "Could not save the selected image."
          )
        });
      }
    }
    sendImageResult();
    return true;
  }
});
