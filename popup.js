let currentDishData = null;
let currentDishImage = null;
let imageLoadVersion = 0;

function getBundledRecipeImage() {
  return chrome.runtime.getURL("assets/pasta.svg");
}

function setBundledRecipeImage(image, imageTag, credit, tagText = "RECIPE IDEA") {
  image.dataset.source = "test";
  image.src = getBundledRecipeImage();
  image.alt = "Illustration of a bowl of tomato pasta";
  imageTag && (imageTag.textContent = tagText);
  if (credit) {
    credit.hidden = true;
    credit.removeAttribute("href");
    credit.textContent = "";
  }
  currentDishImage = null;
}

function stripHtml(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

async function findDishImage(dishName) {
  const search = new URL("https://commons.wikimedia.org/w/api.php");
  search.search = new URLSearchParams({
    action: "query",
    generator: "search",
    gsrsearch: dishName,
    gsrnamespace: "6",
    gsrlimit: "20",
    prop: "imageinfo",
    iiprop: "url|extmetadata",
    iiurlwidth: "600",
    format: "json",
    origin: "*",
  }).toString();

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  let response;
  try {
    response = await fetch(search.href, { signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    throw new Error(`Wikimedia Commons image search returned HTTP ${response.status}.`);
  }

  const result = await response.json();
  const pages = Object.values(result?.query?.pages || {}).sort(
    (first, second) => (first.index ?? Infinity) - (second.index ?? Infinity),
  );
  for (const page of pages) {
    const info = page?.imageinfo?.[0];
    const imageUrl = info?.thumburl || info?.url;
    const sourceUrl = info?.descriptionurl;
    if (
      !/\.(jpe?g|png|webp)$/i.test(page?.title || "") ||
      !isCommonsImageUrl(imageUrl) ||
      !isCommonsUrl(sourceUrl, "commons.wikimedia.org")
    ) {
      continue;
    }

    const artist = stripHtml(info.extmetadata?.Artist?.value);
    const license = stripHtml(info.extmetadata?.LicenseShortName?.value);
    const credit = [
      artist ? `Photo: ${artist}` : "Photo via Wikimedia Commons",
      license,
    ].filter(Boolean).join(" · ");
    return { url: imageUrl, sourceUrl, credit };
  }
  return null;
}

function isCommonsUrl(value, hostname) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.hostname === hostname;
  } catch {
    return false;
  }
}

function isCommonsImageUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" &&
      ["upload.wikimedia.org", "thumb.wikimedia.org"].includes(parsed.hostname);
  } catch {
    return false;
  }
}
let activeProfile = null;

async function loadRecipeResponse() {
  const title = document.getElementById("dish-name");
  if (!title) {
    console.error("Could not find the recipe title element.");
    return;
  }
  const defaultTitle = title.textContent;
  try {
    const response = await getRecipeResponse();
    if (!response) {
      title.textContent = await getSelectedText() || defaultTitle;
      return;
    }
 
    if (!response.ok) {
      currentDishData = null;
      const error = response.error || {};
      const details = [
        error.code,
        Number.isInteger(error.status) ? `HTTP ${error.status}` : null
      ].filter(Boolean);
      const message = [
        error.message || "The recipe request could not be completed.",
        details.length ? `(${details.join(", ")})` : ""
      ].filter(Boolean).join(" ");
      CooksRender.renderMessage(message);
      return;
    }

    currentDishData = isValidDish(response.data) ? response.data : null;
    CooksRender.renderRecipe(response.data);
    if (currentDishData) {
      await loadPopupImage();
      await updateSaveButtonState();
    } else {
      setSaveButtonEnabled(false);
    }
  } catch (error) {
    console.error("Could not load the recipe response:", error);
    currentDishData = null;
    setSaveButtonEnabled(false);
  }
}

function isValidDish(data) {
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

function setSaveButtonEnabled(enabled) {
  const saveButton = document.getElementById("favorite-button");
  if (saveButton) {
    saveButton.disabled = !enabled;
    if (!enabled) {
      saveButton.setAttribute("aria-pressed", "false");
      saveButton.textContent = "♡";
      saveButton.setAttribute("aria-label", "Add recipe to favorites");
      saveButton.title = "Add to favorites";
    }
  }
}

function setSaveStatus(message) {
  const status = document.getElementById("save-status");
  if (status) {
    status.textContent = message;
    status.hidden = !message;
  }
}

function getSavedRecipeStorageKey(userId) {
  return `cooksSavedRecipes:${encodeURIComponent(userId)}`;
}

function getInstructionCharacterCount(recipe) {
  return recipe.steps.join("").length;
}

function isSameSavedRecipe(savedRecipe, dishData) {
  return Boolean(savedRecipe) &&
    typeof savedRecipe.dishName === "string" &&
    savedRecipe.dishName.trim().toLocaleLowerCase() ===
      dishData.dishName.trim().toLocaleLowerCase() &&
    savedRecipe.recipe &&
    Array.isArray(savedRecipe.recipe.steps) &&
    getInstructionCharacterCount(savedRecipe.recipe) ===
      getInstructionCharacterCount(dishData.recipe);
}

function isSavedDish(savedRecipes, dishData) {
  for (let index = 0; index < savedRecipes.length; index += 1) {
    if (isSameSavedRecipe(savedRecipes[index], dishData)) {
      return true;
    }
  }
  return false;
}

async function updateSaveButtonState() {
  const saveButton = document.getElementById("favorite-button");
  if (!saveButton || !currentDishData) {
    setSaveButtonEnabled(false);
    return;
  }

  if (!activeProfile) {
    setSaveButtonEnabled(false);
    return;
  }

  const userId = activeProfile.userId;
  const storageKey = getSavedRecipeStorageKey(userId);
  const stored = await chrome.storage.local.get(storageKey);
  const savedRecipes = Array.isArray(stored[storageKey]) ? stored[storageKey] : [];
  const isSaved = isSavedDish(savedRecipes, currentDishData);
  saveButton.disabled = false;
  saveButton.setAttribute("aria-pressed", String(isSaved));
  saveButton.textContent = isSaved ? "♥" : "♡";
  saveButton.setAttribute("aria-label", isSaved ? "Remove recipe from favorites" : "Add recipe to favorites");
  saveButton.title = isSaved ? "Remove from favorites" : "Add to favorites";
}

async function toggleSavedRecipe() {
  const saveButton = document.getElementById("favorite-button");
  if (!activeProfile) {
    setSaveStatus("Sign in to save recipes to your favorites.");
    return;
  }
  if (!saveButton || !isValidDish(currentDishData)) {
    setSaveStatus("Only a valid generated dish can be saved.");
    return;
  }

  saveButton.disabled = true;
  setSaveStatus("");
  try {
    const userId = activeProfile.userId;
    const storageKey = getSavedRecipeStorageKey(userId);
    const stored = await chrome.storage.local.get(storageKey);
    const savedRecipes = Array.isArray(stored[storageKey]) ? stored[storageKey] : [];
    const alreadySaved = isSavedDish(savedRecipes, currentDishData);
    let updatedRecipes = [];
    if (alreadySaved) {
      for (let index = 0; index < savedRecipes.length; index += 1) {
        if (!isSameSavedRecipe(savedRecipes[index], currentDishData)) {
          updatedRecipes.push(savedRecipes[index]);
        }
      }
    } else {
      const recipeToSave = Object.assign({}, currentDishData);
      const dishImage = document.getElementById("dish-image");
      recipeToSave.savedImage = dishImage ? dishImage.src : "";
      recipeToSave.savedAt = new Date().toISOString();
      updatedRecipes = savedRecipes.slice();
      updatedRecipes.push(recipeToSave);
    }

    await chrome.storage.local.set({ [storageKey]: updatedRecipes });
    saveButton.setAttribute("aria-pressed", String(!alreadySaved));
    saveButton.textContent = alreadySaved ? "♡" : "♥";
    saveButton.setAttribute("aria-label", alreadySaved ? "Add recipe to favorites" : "Remove recipe from favorites");
    saveButton.title = alreadySaved ? "Add to favorites" : "Remove from favorites";
    setSaveStatus(alreadySaved
      ? "Removed from your favorites."
      : "Recipe added to your favorites.");
    await refreshFavorites();
  } catch (error) {
    console.error("Could not save the recipe:", error);
    setSaveStatus("Could not update your saved recipes. Please try again.");
  } finally {
    saveButton.disabled = false;
  }
}
 
// Prefer the page's selected image, then find a matching Wikimedia Commons photo.
async function loadPopupImage({ ignoreSelectedImage = false } = {}) {
  const image = document.getElementById("dish-image");
  if (!image) {
    console.error("Could not find the popup image element.");
    return;
  }
 
  const version = ++imageLoadVersion;
  const imageTag = document.querySelector(".image-tag");
  const testImageUrl = chrome.runtime.getURL("assets/pasta.svg");
  image.dataset.source = "test";
  image.addEventListener("error", function () {
    if (image.dataset.source === "selected") {
      image.dataset.source = "test";
      image.src = testImageUrl;
      image.alt = "Illustration of a bowl of tomato pasta";
      if (imageTag) {
        imageTag.textContent = "RECIPE IDEA";
      }
    });
    image.dataset.errorHandlerRegistered = "true";
  }

  try {
    const selectedImageUrl = ignoreSelectedImage ? null : await getSelectedImage();
    if (version !== imageLoadVersion) return;
    if (selectedImageUrl) {
      currentDishImage = null;
      image.dataset.source = "selected";
      image.src = selectedImageUrl;
      image.alt = "Image selected from a webpage";
      if (imageTag) imageTag.textContent = "SELECTED IMAGE";
      if (credit) credit.hidden = true;
      return;
    }

    const dishName =
      currentDishData?.dishName ||
      document.getElementById("dish-name")?.textContent?.trim();
    if (!dishName) {
      setBundledRecipeImage(image, imageTag, credit);
      return;
    }

    const dishImage = await findDishImage(dishName);
    if (version !== imageLoadVersion) return;
    if (!dishImage) {
      console.warn(`No related Wikimedia Commons image was found for "${dishName}".`);
      setBundledRecipeImage(image, imageTag, credit);
      return;
    }

    currentDishImage = dishImage;
    image.dataset.source = "dish";
    image.src = dishImage.url;
    image.alt = `Photo of ${dishName}`;
    if (imageTag) imageTag.textContent = "DISH PHOTO";
    if (credit) {
      credit.href = dishImage.sourceUrl;
      credit.textContent = dishImage.credit;
      credit.hidden = !dishImage.credit;
    }
  } catch (error) {
    if (version !== imageLoadVersion) return;
    console.error("Could not load a related recipe image:", error);
    setBundledRecipeImage(image, imageTag, credit, "PHOTO UNAVAILABLE");
  }
}
 
if (chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener(function (changes, areaName) {
    if (
      areaName !== "local" ||
      (!changes.recipeResponse && !changes.selectedImageUrl)
    ) {
      return;
    }

    loadRecipeResponse();
    loadPopupImage();
  });
}

loadRecipeResponse();
loadPopupImage();

const authView = document.getElementById("auth-view");
const recipeView = document.getElementById("recipe-view");
const favoritesView = document.getElementById("favorites-view");
const accountView = document.getElementById("account-view");
const googleSignInButton = document.getElementById("google-sign-in");
const authError = document.getElementById("auth-error");

function showView(view) {
  if (authView) authView.hidden = view !== "auth";
  if (recipeView) recipeView.hidden = view !== "recipe";
  if (favoritesView) favoritesView.hidden = view !== "favorites";
  if (accountView) accountView.hidden = view !== "account";
}

function setActiveProfile(profile) {
  activeProfile = null;
  if (profile && profile.provider === "google" && profile.userId) {
    activeProfile = profile;
  }
  const isSignedIn = Boolean(activeProfile);
  const favoritesButton = document.getElementById("show-favorites");
  const saveButton = document.getElementById("favorite-button");
  if (favoritesButton) favoritesButton.hidden = !isSignedIn;
  if (saveButton) saveButton.hidden = !isSignedIn;
}

function showAccount(profile) {
  setActiveProfile(profile);
  document.getElementById("account-username").textContent = profile.name || profile.email;
  document.getElementById("account-email").textContent = profile.email;
}

async function refreshFavorites() {
  const list = document.getElementById("favorites-list");
  if (!list) return;
  if (!activeProfile) {
    list.replaceChildren();
    document.getElementById("favorites-empty").hidden = false;
    document.getElementById("favorites-count").textContent = "0";
    return;
  }
  const key = getSavedRecipeStorageKey(activeProfile.userId);
  const stored = await chrome.storage.local.get(key);
  const recipes = Array.isArray(stored[key]) ? stored[key] : [];
  list.replaceChildren();
  document.getElementById("favorites-empty").hidden = recipes.length > 0;
  document.getElementById("favorites-count").textContent = String(recipes.length);
  for (const recipe of recipes) {
    const row = document.createElement("article");
    row.className = "favorite-item";
    const image = document.createElement("img");
    image.src = recipe.savedImage || chrome.runtime.getURL("assets/pasta.svg");
    image.alt = "";
    const name = document.createElement("strong");
    name.textContent = recipe.dishName;
    const copy = document.createElement("div");
    copy.className = "favorite-copy";
    copy.append(name);
    if (recipe.savedImageCredit && recipe.savedImageSource) {
      const imageCredit = document.createElement("a");
      imageCredit.className = "favorite-credit";
      imageCredit.href = recipe.savedImageSource;
      imageCredit.target = "_blank";
      imageCredit.rel = "noopener noreferrer";
      imageCredit.textContent = recipe.savedImageCredit;
      copy.append(imageCredit);
    }
    const open = document.createElement("button");
    open.type = "button";
    open.className = "favorite-open";
    open.setAttribute("aria-label", `Open ${recipe.dishName} recipe`);
    open.textContent = "→";
    open.addEventListener("click", function () {
      CooksRender.renderRecipe(recipe);
      const dishImage = document.getElementById("dish-image");
      dishImage.src = recipe.savedImage || chrome.runtime.getURL("assets/pasta.svg");
      dishImage.alt = `Image of ${recipe.dishName}`;
      dishImage.dataset.source = recipe.savedImage
        ? recipe.savedImageSource ? "dish" : "selected"
        : "test";
      const imageTag = document.querySelector(".image-tag");
      if (imageTag) {
        imageTag.textContent = recipe.savedImageSource
          ? "DISH PHOTO"
          : recipe.savedImage ? "SAVED IMAGE" : "RECIPE IDEA";
      }
      const dishCredit = document.getElementById("image-credit");
      currentDishImage = recipe.savedImageSource
        ? {
            credit: recipe.savedImageCredit || "",
            sourceUrl: recipe.savedImageSource,
          }
        : null;
      if (dishCredit) {
        dishCredit.href = recipe.savedImageSource || "";
        dishCredit.textContent = recipe.savedImageCredit || "";
        dishCredit.hidden = !recipe.savedImageCredit || !recipe.savedImageSource;
      }
      currentDishData = recipe;
      updateSaveButtonState();
      showView("recipe");
    });
    row.append(image, copy, open);
    list.append(row);
  }
}

if (googleSignInButton) {
  googleSignInButton.addEventListener("click", async function () {
    authError.hidden = true;
    googleSignInButton.disabled = true;
    const originalLabel = googleSignInButton.textContent;
    googleSignInButton.textContent = "Connecting to Google…";

    try {
      const profile = await CooksUserSession.signIn();
      showAccount(profile);
      showView("recipe");
      await updateSaveButtonState();
      await refreshFavorites();
    } catch (error) {
      authError.textContent =
        "Google sign-in isn't available for your Chrome profile. Please try again, switch to a different profile, or access Cooks as a guest.";
      authError.hidden = false;
    } finally {
      googleSignInButton.disabled = false;
      googleSignInButton.textContent = originalLabel;
    }
  });
}

const guestButton = document.getElementById("continue-as-guest");
if (guestButton) {
  guestButton.addEventListener("click", function () {
    authError.hidden = true;
    setActiveProfile(null);
    showView("recipe");
    setSaveButtonEnabled(false);
  });
}

const favoritesLink = document.getElementById("show-favorites");
if (favoritesLink) {
  favoritesLink.addEventListener("click", async function () {
    if (!activeProfile) {
      return;
    }
    await refreshFavorites();
    showView("favorites");
  });
}

const showRecipeButton = document.getElementById("show-recipe");
if (showRecipeButton) {
  showRecipeButton.addEventListener("click", function () {
    showView("recipe");
  });
}

const backFromFavoritesButton = document.getElementById("back-from-favorites");
if (backFromFavoritesButton) {
  backFromFavoritesButton.addEventListener("click", function () {
    showView("recipe");
  });
}

const accountButton = document.getElementById("account-button");
if (accountButton) {
  accountButton.addEventListener("click", function () {
    showView(activeProfile ? "account" : "auth");
  });
}

const favoritesAccountButton = document.getElementById("favorites-account-button");
if (favoritesAccountButton) {
  favoritesAccountButton.addEventListener("click", function () {
    showView(activeProfile ? "account" : "auth");
  });
}

const backFromAccountButton = document.getElementById("back-from-account");
if (backFromAccountButton) {
  backFromAccountButton.addEventListener("click", function () {
    showView("recipe");
  });
}

async function signOutToLogin() {
  const accountError = document.getElementById("account-error");
  accountError.hidden = true;
  try {
    await CooksUserSession.signOut();
    setActiveProfile(null);
    showView("auth");
  } catch (error) {
    console.error("Could not sign out of Google:", error);
    setActiveProfile(null);
    showView("auth");
    authError.textContent = error.message || "Could not fully sign out of Google.";
    authError.hidden = false;
  }
}

const signOutButton = document.getElementById("sign-out");
if (signOutButton) {
  signOutButton.addEventListener("click", signOutToLogin);
}
setActiveProfile(null);

async function restorePopupSession() {
  if (!authView) return;
  try {
    const profile = await CooksUserSession.getCurrentProfile();
    if (!profile) {
      setActiveProfile(null);
      showView("auth");
      return;
    }

    showAccount(profile);
    showView("recipe");
    await updateSaveButtonState();
    await refreshFavorites();
  } catch (error) {
    console.error("Could not restore the Google sign-in session:", error);
    authError.textContent = error.message || "Could not restore your sign-in session.";
    authError.hidden = false;
    showView("auth");
  }
}
restorePopupSession();

const favoriteButton = document.getElementById("favorite-button");
if (favoriteButton) {
  favoriteButton.addEventListener("click", toggleSavedRecipe);
}

const recipeFiles = document.getElementById("recipe-files");
const fileSelectionStatus = document.getElementById("file-selection-status");
const fileUploadButton = document.getElementById("file-upload-button");
let fileDragDepth = 0;
const MAX_UPLOADED_IMAGE_BYTES = 20 * 1024 * 1024;  // 15 MiB
const supportedImageTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif"
]);
const supportedImageExtensions = new Set([
  "jpg",
  "jpeg",
  "png",
  "webp",
  "heic",
  "heif"
]);

function isSupportedImage(file) {
  const mimeType = file.type.toLowerCase();
  if (mimeType) {
    return supportedImageTypes.has(mimeType);
  }

  const extension = file.name.split(".").pop()?.toLowerCase();
  return Boolean(extension && supportedImageExtensions.has(extension));
}

recipeFiles?.addEventListener("change", () => {
  if (!recipeFiles || !fileSelectionStatus) {
    return;
  }

  const files = Array.from(recipeFiles.files || []);
  const supportedFiles = files.filter(isSupportedImage);
  const oversizedFiles = supportedFiles.filter(
    (file) => file.size > MAX_UPLOADED_IMAGE_BYTES
  );
  const eligibleFiles = supportedFiles.filter(
    (file) => file.size <= MAX_UPLOADED_IMAGE_BYTES
  );
  const acceptedFiles = eligibleFiles.slice(0, 1);
  const rejectedFiles = files.filter((file) => !isSupportedImage(file));
  const additionalFiles = eligibleFiles.slice(1);
  const acceptedFileList = new DataTransfer();
  acceptedFiles.forEach((file) => acceptedFileList.items.add(file));
  recipeFiles.files = acceptedFileList.files;

  const messages = [];
  if (acceptedFiles.length) {
    messages.push(
      `Selected locally (not uploaded): ${acceptedFiles.map((file) => file.name).join(", ")}`
    );
  }
  if (rejectedFiles.length) {
    messages.push(
      `Rejected unsupported file types: ${rejectedFiles.map((file) => file.name).join(", ")}. Choose JPEG, PNG, WebP, HEIC, or HEIF images.`
    );
  }
  if (oversizedFiles.length) {
    messages.push(
      `Rejected files over 20 MiB: ${oversizedFiles.map((file) => file.name).join(", ")}.`
    );
  }
  if (additionalFiles.length) {
    messages.push(
      `Only one file can be selected. Not selected: ${additionalFiles.map((file) => file.name).join(", ")}.`
    );
  }

  fileSelectionStatus.hidden = messages.length === 0;
  fileSelectionStatus.textContent = messages.join(" ");
});

function containsDraggedFiles(event) {
  return Array.from(event.dataTransfer?.types || []).includes("Files");
}

fileUploadButton?.addEventListener("dragenter", (event) => {
  if (!containsDraggedFiles(event)) {
    return;
  }

  event.preventDefault();
  fileDragDepth += 1;
  fileUploadButton.classList.add("is-dragging");
});

fileUploadButton?.addEventListener("dragover", (event) => {
  if (!containsDraggedFiles(event)) {
    return;
  }

  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
});

fileUploadButton?.addEventListener("dragleave", (event) => {
  if (!containsDraggedFiles(event)) {
    return;
  }

  fileDragDepth = Math.max(0, fileDragDepth - 1);
  if (fileDragDepth === 0) {
    fileUploadButton.classList.remove("is-dragging");
  }
});

fileUploadButton?.addEventListener("drop", (event) => {
  if (!containsDraggedFiles(event)) {
    return;
  }

  event.preventDefault();
  fileDragDepth = 0;
  fileUploadButton.classList.remove("is-dragging");

  if (!recipeFiles || !event.dataTransfer.files.length) {
    return;
  }

  const droppedFiles = new DataTransfer();
  Array.from(event.dataTransfer.files).forEach((file) => droppedFiles.items.add(file));
  recipeFiles.files = droppedFiles.files;
  recipeFiles.dispatchEvent(new Event("change", { bubbles: true }));
});

// Demo recipe preview
if (location.protocol === "chrome-extension:") {
  CooksRender.renderRecipe(CooksRender.demoRecipe);
  currentDishData = {
    isDish: true,
    confidence: 1,
    dishName: CooksRender.demoRecipe.name,
    recipe: {
      ingredients: CooksRender.demoRecipe.ingredients,
      steps: CooksRender.demoRecipe.instructions,
    },
    category: CooksRender.demoRecipe.category,
    description: CooksRender.demoRecipe.description,
    cookTime: CooksRender.demoRecipe.cookTime,
    servings: CooksRender.demoRecipe.servings,
    difficulty: CooksRender.demoRecipe.difficulty,
  };
  updateSaveButtonState();
}
