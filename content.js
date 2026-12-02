(function () {
if (globalThis.__cooksContentScriptLoaded) {
  return;
}
globalThis.__cooksContentScriptLoaded = true;

let contextImage = null;

// Capture context-menu image
document.addEventListener("contextmenu", function (event) {
  const target = event.target;
  if (target instanceof HTMLImageElement) {
    contextImage = {
      imageUrl: target.currentSrc || target.src,
      altText: target.alt || "",
    };
  } else {
    contextImage = null;
  }
}, true);

// Build selection requests
function createTextRequestPackage(text) {
  return {
    type: "IDENTIFY_DISH_FROM_TEXT",
    payload: {
      text: text.trim(),
      pageUrl: window.location.href,
    },
  };
}

// Package the selected image URL, optional alt text, and source page.
function createImageRequestPackage(imageUrl, altText, imagePermissionGranted) {
  if (typeof altText === "undefined") {
    altText = "";
  }
  if (typeof imagePermissionGranted === "undefined") {
    imagePermissionGranted = true;
  }
  return {
    type: "IDENTIFY_DISH_FROM_IMAGE",
    payload: {
      imageUrl: imageUrl,
      altText: altText,
      pageUrl: window.location.href,
      imagePermissionGranted: imagePermissionGranted,
    },
  };
}

// Send the selected text or image
function sendSelectionPackage(message) {
  const payload = message && message.payload ? message.payload : {};
  const selectionType = payload.selectionType;
  const fallbackText = payload.fallbackText;
  const fallbackImageUrl = payload.fallbackImageUrl;
  const imagePermissionGranted = payload.imagePermissionGranted;
  let requestPackage;
  const MAX_TEXT_LENGTH = 1000;

  if (selectionType === "text") {
    const selection = window.getSelection();
    let selectedText = "";
    if (selection) {
      selectedText = selection.toString().trim();
    }
    if (!selectedText && typeof fallbackText === "string") {
      selectedText = fallbackText.trim();
    }
    if (!selectedText) {
      throw new Error("No selected text was available.");
    }
    if (selectedText.length > MAX_TEXT_LENGTH) {
      throw new Error("Selected text is too long.");
    }
    requestPackage = createTextRequestPackage(selectedText);
  } else if (selectionType === "image") {
    const imageUrl = contextImage && contextImage.imageUrl
      ? contextImage.imageUrl
      : fallbackImageUrl;
    if (!imageUrl) {
      throw new Error("No selected image URL was available.");
    }
    requestPackage = createImageRequestPackage(
      imageUrl,
      contextImage && contextImage.altText ? contextImage.altText : "",
      imagePermissionGranted === false ? false : true
    );
  } else {
    throw new Error("Unsupported selection type.");
  }

  return chrome.runtime.sendMessage(requestPackage);
}

// Return the response to the page
function returnResponseToPage(response) {
  window.postMessage(
    {
      source: "cooks-extension",
      type: "COOKS_RESPONSE",
      payload: response,
    },
    window.location.origin
  );
}

// Handle selection capture
chrome.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
  if (!message || message.type !== "COOKS_CAPTURE_SELECTION") {
    return;
  }

  async function sendSelectionResponse() {
    try {
      const response = await sendSelectionPackage(message);
      returnResponseToPage(response);
      sendResponse(response);
    } catch (error) {
      const payload = message.payload || {};
      const selectionType = payload.selectionType;
      try {
        const response = await chrome.runtime.sendMessage({
          type: "COOKS_SELECTION_ERROR",
          payload: {
            selectionType: selectionType,
            selectionValue: selectionType === "text"
              ? payload.fallbackText
              : payload.fallbackImageUrl,
            message: error.message,
          },
        });
        returnResponseToPage(response);
        sendResponse(response);
      } catch (reportError) {
        console.error("Could not report the selection error to the extension:", reportError);
        const response = {
          type: "COOKS_ERROR",
          payload: {
            ok: false,
            error: {
              code: "client_unavailable",
              message: error.message || "Could not reach Cooks.",
            },
          },
        };
        returnResponseToPage(response);
        sendResponse(response);
      }
    }
  }
  sendSelectionResponse();

  return true;
});
})();
