function initializeCooksCard() {
  if (globalThis.__cooksCardLoaded) return;
  globalThis.__cooksCardLoaded = true;
 
  const HOST_ID = "cooks-card-host";
  const TEST_IMAGE = "assets/pasta.svg";
  let host = null;
  let shadow = null;
  let currentDishData = null;
 
  // In-page recipe card markup
  const CARD_HTML = `
    <div class="cooks-shell">
      <main class="recipe-card" aria-labelledby="dish-name">
        <div class="topline">
          <span class="brand-mark" aria-hidden="true">c.</span>
          <span class="brand-name">Cooks</span>
          <div class="header-actions">
            <button class="icon-button like-button" id="favorite-button" type="button"
              aria-label="Add recipe to favorites" aria-pressed="false" title="Add to favorites" disabled>♡</button>
          </div>
        </div>
        <div class="hero-wrap">
          <img id="dish-image" class="hero-image" alt="">
          <span class="image-tag" id="image-tag">RECIPE IDEA</span>
        </div>
        <section class="recipe-content">
          <p class="eyebrow" id="recipe-category"></p>
          <h1 id="dish-name"></h1>
          <p class="recipe-status" id="recipe-status" role="status" aria-live="polite" hidden></p>
          <p class="save-status" id="favorite-status" role="status" aria-live="polite" hidden></p>
          <p class="description" id="dish-description"></p>
          <div class="meta-row" id="recipe-details" aria-label="Recipe details">
            <span><span aria-hidden="true">◷</span> <strong id="cook-time"></strong></span>
            <span><span aria-hidden="true">♧</span> <strong id="servings"></strong></span>
            <span class="difficulty" id="difficulty"></span>
          </div>
          <div class="section-heading" id="ingredients-heading">
            <button class="section-toggle" id="ingredients-toggle" type="button" aria-expanded="true" aria-controls="ingredients">
              <h2>What you'll need</h2><span class="section-chevron" aria-hidden="true">⌄</span>
            </button><span class="small-note">INGREDIENTS</span>
          </div>
          <ul id="ingredients" class="ingredient-list"></ul>
          <div class="section-heading steps-heading" id="steps-heading">
            <button class="section-toggle" id="steps-toggle" type="button" aria-expanded="true" aria-controls="instructions">
              <h2>Make it</h2><span class="section-chevron" aria-hidden="true">⌄</span>
            </button><span class="small-note">IN A FEW STEPS</span>
          </div>
          <ol id="instructions" class="steps-list"></ol>
          <a id="youtube-link" class="video-link" target="_blank" rel="noopener noreferrer">
            <span class="play-icon" aria-hidden="true">▶</span>
            <span><strong>Watch a recipe video</strong><small>YouTube · cooking walkthroughs</small></span>
            <span class="link-arrow" aria-hidden="true">↗</span>
          </a>
          <div class="references-block" id="references-block">
            <h2>References</h2>
            <div id="references" class="reference-list"></div>
          </div>
          <p class="footer-note" id="footer-note">A starting point for your next meal ✳</p>
        </section>
      </main>
    </div>`;
 
  function openCard(data, options) {
    if (typeof data === "undefined") {
      data = CooksRender.demoRecipe;
    }
    if (typeof options === "undefined") {
      options = {};
    }
    closeCard();
    const oldHost = document.getElementById(HOST_ID);
    if (oldHost) {
      oldHost.remove();
    }
 
    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText =
      "all: initial; position: fixed; top: 16px; right: 16px; " +
      "z-index: 2147483647; max-height: calc(100vh - 32px); overflow-y: auto;";
 
    shadow = host.attachShadow({ mode: "open" });
 
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = chrome.runtime.getURL("popup.css");
    shadow.append(stylesheet);
 
    const wrapper = document.createElement("div");
    wrapper.innerHTML = CARD_HTML; 
    shadow.append(wrapper);
 
    document.documentElement.append(host);
 
    currentDishData = data && data.isDish === true ? data : null;
    const favoriteButton = shadow.getElementById("favorite-button");
    if (favoriteButton) {
      favoriteButton.addEventListener("click", toggleFavorite);
    }
    if (data) CooksRender.renderRecipe(data, shadow);
    if (options.title) CooksRender.setText("dish-name", options.title, "", shadow);
    if (options.loading) CooksRender.setLoading(true, shadow, options.status);
    else setStatus(options.status);
    setImage(shadow, options.imageUrl, options.imageLabel);
    updateFavoriteButtonState();
    enableDismiss();
  }
 
  // Update the open card
  function updateCard(data) {
    if (host && shadow) {
      currentDishData = data && data.isDish === true ? data : null;
      CooksRender.renderRecipe(data, shadow);
      updateFavoriteButtonState();
    }
  }

  function isValidDishData(data) {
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

  function setFavoriteState(isFavorite) {
    if (!shadow) {
      return;
    }
    const button = shadow.getElementById("favorite-button");
    if (!button) return;
    button.setAttribute("aria-pressed", String(isFavorite));
    button.textContent = isFavorite ? "♥" : "♡";
    button.setAttribute(
      "aria-label",
      isFavorite ? "Remove recipe from favorites" : "Add recipe to favorites",
    );
    button.title = isFavorite ? "Remove from favorites" : "Add to favorites";
  }

  function setFavoriteStatus(message) {
    if (!shadow) {
      return;
    }
    const status = shadow.getElementById("favorite-status");
    if (!status) return;
    status.textContent = message || "";
    status.hidden = !message;
  }

  async function updateFavoriteButtonState() {
    const root = shadow;
    const dishData = currentDishData;
    if (!root) {
      return;
    }
    const button = root.getElementById("favorite-button");
    if (!button) return;
    button.disabled = !isValidDishData(dishData);
    setFavoriteState(false);
    if (button.disabled) return;

    try {
      const response = await chrome.runtime.sendMessage({
        type: "COOKS_GET_FAVORITE_STATE",
        payload: { dishData: dishData },
      });
      if (shadow !== root || currentDishData !== dishData) return;
      if (!response || response.type !== "COOKS_FAVORITE_RESULT" || response.error) {
        return;
      }
      if (response.payload && response.payload.authenticated) {
        setFavoriteState(response.payload.isFavorite === true);
      } else {
        button.title = "Sign in with Google to save favorites";
      }
    } catch (error) {
      console.error("Could not load the recipe favorite state:", error);
    }
  }

  async function toggleFavorite() {
    const root = shadow;
    const dishData = currentDishData;
    if (!root) {
      return;
    }
    const button = root.getElementById("favorite-button");
    if (!button || !isValidDishData(dishData)) return;

    button.disabled = true;
    setFavoriteStatus("");
    try {
      const response = await chrome.runtime.sendMessage({
        type: "COOKS_TOGGLE_FAVORITE",
        payload: {
          dishData: dishData,
          imageUrl: root.getElementById("dish-image")
            ? root.getElementById("dish-image").src
            : "",
        },
      });
      if (shadow !== root || currentDishData !== dishData) return;
      if (!response || response.type !== "COOKS_FAVORITE_RESULT") {
        throw new Error("Could not update this recipe's favorites.");
      }
      if (response.error) {
        if (response.error.code === "auth_required") {
          setFavoriteStatus("Sign in with Google from the extension popup to save favorites.");
          return;
        }
        throw new Error(response.error.message || "Could not update this recipe's favorites.");
      }

      const isFavorite = response.payload && response.payload.isFavorite === true;
      setFavoriteState(isFavorite);
      setFavoriteStatus(isFavorite
        ? "Recipe added to your favorites."
        : "Recipe removed from your favorites.");
    } catch (error) {
      console.error("Could not update recipe favorites:", error);
      setFavoriteStatus(error.message || "Could not update your favorites. Please try again.");
    } finally {
      if (shadow === root && currentDishData === dishData) {
        button.disabled = false;
      }
    }
  }
 
  // Show lookup status
  function setStatus(message) {
    if (!shadow) {
      return;
    }
    const status = shadow.getElementById("recipe-status");
    if (!status) return;
    status.hidden = !message;
    status.textContent = message || "";
  }

  function showMessage(message) {
    if (shadow) CooksRender.renderMessage(message, "Recipe unavailable", shadow);
  }
 
  function setImage(root, imageUrl, imageLabel) {
    if (typeof imageLabel === "undefined") {
      imageLabel = "SELECTED IMAGE";
    }
    const image = root.getElementById("dish-image");
    const tag = root.getElementById("image-tag");
    const testUrl = chrome.runtime.getURL(TEST_IMAGE);
    if (!image) return;
 
    // Fall back when the selected image fails
    image.addEventListener("error", function () {
      if (image.src !== testUrl) {
        image.src = testUrl;
        image.alt = "Illustration of a bowl of tomato pasta";
        if (tag) tag.textContent = "RECIPE IDEA";
      }
    });
 
    if (imageUrl) {
      image.src = imageUrl;
      image.alt = "Image selected from a webpage";
      if (tag) tag.textContent = imageLabel;
    } else {
      image.src = testUrl;
      image.alt = "Illustration of a bowl of tomato pasta";
    }
  }
 
  function closeCard() {
    disableDismiss();
    if (host) host.remove();
    host = null;
    shadow = null;
    currentDishData = null;
  }
 
  // Dismiss card on outside click
  function onPointerDownOutside(event) {
    if (host && !event.composedPath().includes(host)) {
      closeCard();
    }
  }
 
  function onKeyDown(event) {
    if (event.key === "Escape") closeCard();
  }
 

  function onWindowBlur() {
    setTimeout(function () {
      if (host && document.activeElement && document.activeElement.tagName === "IFRAME") {
        closeCard();
      }
    }, 0);
  }
 
  // Manage dismissal listeners
  function enableDismiss() {
    document.addEventListener("pointerdown", onPointerDownOutside, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
  }
 
  function disableDismiss() {
    document.removeEventListener("pointerdown", onPointerDownOutside, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("blur", onWindowBlur);
  }

  globalThis.__cooksCard = {
    open: openCard,
    update: updateCard,
    setStatus: setStatus,
    setLoading: function (message) {
      if (shadow) CooksRender.setLoading(true, shadow, message);
    },
    showMessage: showMessage,
    close: closeCard,
    isOpen: function () {
      return host !== null;
    },
  };
}
initializeCooksCard();
