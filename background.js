const IMAGE_MENU_ID = "use-image-in-dishfind";
const TEXT_MENU_ID = "use-text-in-dishfind";

function lookupError(code, message) {
  return { ok: false, error: { code, message } };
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
  return { cache, userId: userId.trim() };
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

function processTextSelection(selectedText) {
  return chrome.storage.local.set({
    selectedText,
    selectedImageUrl: "",
    recipeResponse: null
  }).then(() => {
    const request = { type: "text", text: selectedText };
    return getRecipeCacheScope().then(async (scope) => {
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
      return detectDishFromText(selectedText).then(async (result) => {
        await chrome.storage.local.set({ recipeResponse: result });
        await writeCachedRecipe(scope, request, result);
        return result;
      });
    });
  })
    .catch((error) => {
      console.error("Could not process the selected text:", error);
      const recipeResponse = lookupError(
        "client_unavailable",
        error.message || "Could not process the selected text."
      );
      return chrome.storage.local.set({ recipeResponse })
        .then(() => recipeResponse);
    });
}

function processImageSelection({
  imageUrl,
  altText = "",
  pageUrl = "",
  imageWidth,
  imageHeight,
  imagePermissionGranted = true
}) {
  return chrome.storage.local.set({
    selectedText: "",
    selectedImageUrl: imageUrl,
    recipeResponse: null
  }).then(() => {
    if (!imagePermissionGranted) {
      const result = {
        ok: false,
        error: {
          code: "permission_denied",
          message: "Allow Cooks to access this image's website to identify it."
        }
      };
      return chrome.storage.local.set({ recipeResponse: result }).then(() => result);
    }
    const request = {
      type: "image",
      imageUrl,
      altText,
      pageUrl,
      imageWidth,
      imageHeight,
    };
    return getRecipeCacheScope().then(async (scope) => {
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
      const detector = detect?.detectDishFromImage || globalThis.detectDishFromImage;
      if (typeof detector !== "function") {
        throw new Error("Gemini image detection failed to load. Check config.js and the service worker console.");
      }
      return detector({ imageUrl, altText, pageUrl, imageWidth, imageHeight })
        .then(async (result) => {
          await chrome.storage.local.set({ recipeResponse: result });
          await writeCachedRecipe(scope, request, result);
          return result;
        });
    });
  })
    .catch((error) => {
      console.error("Could not process the selected image:", error);
      const recipeResponse = lookupError(
        "client_unavailable",
        error.message || "Could not process the selected image."
      );
      return chrome.storage.local.set({ recipeResponse })
        .then(() => recipeResponse);
    });
}

// Register context-menu actions
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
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
      () => {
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
      () => {
        if (chrome.runtime.lastError) {
          console.error("Could not create Cooks' text menu:", chrome.runtime.lastError.message);
        }
      }
    );
  });
});

// Route text and image lookups
chrome.contextMenus.onClicked.addListener((info, tab) => {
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
    if (chrome.permissions?.request) {
      try {
        imagePermissionPromise = chrome.permissions.request({
          origins: [`${imageUrl.origin}/*`]
        }).catch((error) => {
          console.error("Could not request access to the selected image host:", error);
          return false;
        });
      } catch (error) {
        console.error("Could not request access to the selected image host:", error);
        imagePermissionPromise = Promise.resolve(false);
      }
    } else {
      console.error("The permissions API is unavailable; image access cannot be requested.");
      imagePermissionPromise = Promise.resolve(false);
    }
  } else {
    fallbackText = info.selectionText?.trim();
    if (!fallbackText) {
      return;
    }
 
    selectionType = "text";
  }
 
  if (typeof tab.id !== "number") {
    console.error("Could not determine which tab sent the selection.");
    return;
  }
 
  const readImageDetails = selectionType === "image"
    ? chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [info.frameId ?? 0] },
        args: [fallbackImageUrl],
        func: (imageUrl) => {
          const normalizeUrl = (value) => {
            try {
              return new URL(value, document.baseURI).href;
            } catch {
              return null;
            }
          };
          const selectedUrl = normalizeUrl(imageUrl);
          const image = Array.from(document.images).find((candidate) =>
            normalizeUrl(candidate.currentSrc || candidate.src) === selectedUrl ||
            normalizeUrl(candidate.src) === selectedUrl
          );

          return image
            ? {
                altText: image.alt || "",
                imageWidth: image.naturalWidth,
                imageHeight: image.naturalHeight
              }
            : null;
        }
      }).then((results) => results[0]?.result || null)
    : Promise.resolve(null);

  Promise.all([readImageDetails, imagePermissionPromise])
    .then(([imageDetails, imagePermissionGranted]) => chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [info.frameId ?? 0] },
      files: ["render-recipe.js", "shadow-card.js", "lookup.js"]
    }).then(() => chrome.tabs.sendMessage(tab.id, {
      type: "COOKS_SHOW_LOOKUP",
      payload: {
        selectionType,
        fallbackText,
        fallbackImageUrl,
        fallbackImageDetails: imageDetails,
        imagePermissionGranted
      }
    }, { frameId: info.frameId ?? 0 })))
    .catch((error) => {
      console.error(
        "Could not show the Cooks card. This page may not allow extension scripts:",
        error
      );
    });
});
 
// Process selections with Gemini
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) {
    return;
  }

  if (
    message?.type === "COOKS_SIGN_IN" ||
    message?.type === "COOKS_GET_CURRENT_USER" ||
    message?.type === "COOKS_SIGN_OUT"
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

    let operation;
    if (message.type === "COOKS_SIGN_IN") {
      operation = session.signIn(message.payload?.profile)
        .then((profile) => ({ profile }));
    } else if (message.type === "COOKS_GET_CURRENT_USER") {
      operation = session.getCurrentUser().then((userId) => ({ userId }));
    } else {
      operation = session.signOut().then(() => ({}));
    }

    operation.then((payload) => {
      sendResponse({ type: "COOKS_USER_SESSION_RESULT", payload });
    }).catch((error) => {
      console.error("Could not complete the user session request:", error);
      sendResponse({
        type: "COOKS_USER_SESSION_RESULT",
        error: { message: error.message || "The user session request failed." }
      });
    });
    return true;
  }

  if (!sender.tab) {
    return;
  }
 
  if (message?.type === "COOKS_SELECTION_ERROR") {
    const { selectionType, selectionValue, message: errorMessage } = message.payload || {};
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
    const savedSelection = selectionType === "text"
      ? { selectedText: typeof selectionValue === "string" ? selectionValue : "", selectedImageUrl: "" }
      : { selectedImageUrl: typeof selectionValue === "string" ? selectionValue : "", selectedText: "" };
 
    chrome.storage.local.set({ ...savedSelection, recipeResponse })
      .then(() => sendResponse({
        type: "COOKS_ERROR",
        payload: recipeResponse
      }))
      .catch((error) => {
        console.error("Could not save the selection processing error:", error);
        sendResponse({
          type: "COOKS_ERROR",
          payload: lookupError(
            "client_unavailable",
            "Could not save the selection processing error."
          )
        });
      });
    return true;
  }
 
  if (message?.type === "IDENTIFY_DISH_FROM_TEXT") {
    const text = message.payload?.text;
    if (typeof text !== "string" || !text.trim()) {
      sendResponse({
        type: "COOKS_ERROR",
        payload: lookupError("bad_input", "The text selection is empty.")
      });
      return;
    }
 
    const selectedText = text.trim();
    processTextSelection(selectedText)
    .then((result) => {
      sendResponse({
        type: "COOKS_RECIPE_RESULT",
        payload: result
      });
    }).catch((error) => {
      console.error("Could not save the selected-text error:", error);
      sendResponse({
        type: "COOKS_ERROR",
        payload: lookupError(
          "client_unavailable",
          "Could not process the selection or save its error."
        )
      });
    });
    return true;
  }
 
  if (message?.type === "IDENTIFY_DISH_FROM_IMAGE") {
    const {
      imageUrl,
      altText,
      pageUrl,
      imageWidth,
      imageHeight,
      imagePermissionGranted
    } = message.payload || {};
    if (typeof imageUrl !== "string" || !imageUrl) {
      sendResponse({
        type: "COOKS_ERROR",
        payload: lookupError("bad_input", "The image URL is missing.")
      });
      return;
    }

    processImageSelection({
      imageUrl,
      altText,
      pageUrl,
      imageWidth,
      imageHeight,
      imagePermissionGranted
    })
      .then((result) => {
        sendResponse({
          type: result?.ok ? "COOKS_RECIPE_RESULT" : "COOKS_ERROR",
          payload: result
        });
      })
      .catch((error) => {
        console.error("Could not save the selected image:", error);
        sendResponse({
          type: "COOKS_ERROR",
          payload: lookupError(
            "client_unavailable",
            "Could not save the selected image."
          )
        });
      });
    return true;
  }
});
