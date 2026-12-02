import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import test from "node:test";

const root = new URL("../", import.meta.url);
const readProjectFile = (path) => readFile(new URL(path, root), "utf8");

class FakeElement {
  constructor(id = "") {
    this.id = id;
    this.textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.dataset = {};
    this.children = [];
    this.listeners = new Map();
    this.attributes = new Map();
    this.files = [];
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  dispatch(type) {
    for (const listener of this.listeners.get(type) || []) {
      listener({ type, target: this });
    }
  }

  append(...children) {
    this.children.push(...children);
  }

  replaceChildren(...children) {
    this.children = [...children];
  }
}

class FakeDataTransfer {
  constructor() {
    const files = [];
    this.items = {
      add(file) {
        files.push(file);
      },
    };
    this.files = files;
  }
}

function createPopupHarness(
  storageData = {},
  protocol = "https:",
  sessionOverrides = {},
  fetchImpl,
) {
  if (typeof sessionOverrides === "function") {
    fetchImpl = sessionOverrides;
    sessionOverrides = {};
  }
  if (typeof fetchImpl !== "function") {
    fetchImpl = async () => ({
      ok: false,
      status: 404,
      async json() {
        return { query: { pages: {} } };
      },
    });
  }
  const ids = [
    "dish-name",
    "recipe-status",
    "recipe-category",
    "dish-description",
    "cook-time",
    "servings",
    "difficulty",
    "recipe-details",
    "ingredients-heading",
    "ingredients",
    "steps-heading",
    "instructions",
    "youtube-link",
    "references",
    "references-block",
    "footer-note",
    "dish-image",
    "image-credit",
    "favorite-button",
    "show-favorites",
    "auth-view",
    "google-sign-in",
    "continue-as-guest",
    "auth-error",
    "favorites-view",
    "recipe-view",
    "account-view",
    "account-username",
    "account-email",
    "account-error",
    "account-button",
    "sign-out",
    "favorites-account-button",
    "favorites-count",
    "favorites-list",
    "favorites-empty",
    "save-status",
    "recipe-files",
    "file-selection-status",
    "file-upload-button",
  ];
  const elements = new Map(ids.map((id) => [id, new FakeElement(id)]));
  elements.get("dish-name").textContent = "Creamy Tomato Pasta";
  elements.get("recipe-status").hidden = true;
  for (const id of ["auth-view", "favorites-view", "recipe-view", "account-view"]) {
    elements.get(id).hidden = true;
  }
  const imageTag = new FakeElement("image-tag");
  const storageChangeListeners = [];
  const document = {
    getElementById: (id) => elements.get(id) || null,
    querySelector: (selector) => selector === ".image-tag" ? imageTag : null,
    createElement: (tagName) => new FakeElement(tagName),
  };
  const chrome = {
    storage: {
      onChanged: {
        addListener(listener) {
          storageChangeListeners.push(listener);
        },
      },
      local: {
        async get(keys) {
          const names = Array.isArray(keys) ? keys : [keys];
          return Object.fromEntries(names.map((key) => [key, storageData[key]]));
        },
        async set(values) {
          Object.assign(storageData, values);
        },
      },
    },
    runtime: {
      getURL: (path) => `chrome-extension://test/${path}`,
    },
  };
  const context = vm.createContext({
    chrome,
    document,
    location: { protocol },
    console: { error() {}, log() {}, warn() {} },
    CooksUserSession: {
      async signIn() {
        return {
          provider: "google",
          userId: "user-123",
          email: "person@example.com",
          name: "Example Person",
          picture: null,
        };
      },
      async getCurrentUser() {
        return "user-123";
      },
      async getCurrentProfile() {
        return null;
      },
      async signOut() {},
      ...sessionOverrides,
    },
    DataTransfer: FakeDataTransfer,
    fetch: fetchImpl,
    AbortController,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
  });

  return {
    context,
    elements,
    imageTag,
    storageData,
    dispatchStorageChange(changes, areaName = "local") {
      for (const listener of storageChangeListeners) {
        listener(changes, areaName);
      }
    },
  };
}

async function loadPopupScripts(context) {
  for (const file of ["render-recipe.js", "selection-data.js", "popup.js"]) {
    vm.runInContext(await readProjectFile(file), context, { filename: file });
  }
}

test("provides Google-only sign-in and connects it to the account UI", async () => {
  const profile = {
    provider: "google",
    userId: "google-user-123",
    email: "person@example.com",
    name: "Example Person",
    picture: null,
  };
  let signInCalls = 0;
  const { context, elements } = createPopupHarness({}, "https:", {
    async signIn() {
      signInCalls += 1;
      return profile;
    },
    async getCurrentUser() {
      return profile.userId;
    },
  });
  const html = await readProjectFile("popup.html");
  await loadPopupScripts(context);
  await new Promise((resolve) => setImmediate(resolve));

  assert.match(html, /id="google-sign-in"/);
  assert.match(html, /id="continue-as-guest"/);
  assert.doesNotMatch(html, /id="switch-account"/);
  assert.doesNotMatch(html, /id="auth-password"|id="auth-form"|id="auth-mode-toggle"/);
  await elements.get("google-sign-in").listeners.get("click")[0]();

  assert.equal(signInCalls, 1);
  assert.equal(elements.get("auth-view").hidden, true);
  assert.equal(elements.get("recipe-view").hidden, false);
  assert.equal(elements.get("account-username").textContent, "Example Person");
  assert.equal(elements.get("account-email").textContent, "person@example.com");
});

test("continues as a guest without saving favorites and offers sign-in from the account icon", async () => {
  const { context, elements, storageData } = createPopupHarness({
    recipeResponse: {
      ok: true,
      data: {
        isDish: true,
        confidence: 0.94,
        dishName: "Pad Thai",
        recipe: {
          ingredients: ["200 g rice noodles"],
          steps: ["Cook the noodles."],
        },
      },
    },
  });
  await loadPopupScripts(context);
  await new Promise((resolve) => setImmediate(resolve));
  await vm.runInContext("loadRecipeResponse()", context);

  await elements.get("continue-as-guest").listeners.get("click")[0]();
  assert.equal(elements.get("auth-view").hidden, true);
  assert.equal(elements.get("recipe-view").hidden, false);
  assert.equal(elements.get("favorite-button").hidden, true);
  assert.equal(elements.get("show-favorites").hidden, true);

  await vm.runInContext("toggleSavedRecipe()", context);
  assert.equal(Object.keys(storageData).some((key) => key.startsWith("cooksSavedRecipes:")), false);

  elements.get("account-button").dispatch("click");
  assert.equal(elements.get("auth-view").hidden, false);
  assert.equal(elements.get("recipe-view").hidden, true);

  await elements.get("google-sign-in").listeners.get("click")[0]();
  assert.equal(elements.get("auth-view").hidden, true);
  assert.equal(elements.get("recipe-view").hidden, false);
  assert.equal(elements.get("favorite-button").hidden, false);
  assert.equal(elements.get("show-favorites").hidden, false);
});

test("shows Google sign-in errors and keeps the sign-in screen available", async () => {
  const { context, elements } = createPopupHarness({}, "https:", {
    async signIn() {
      const error = new Error("Google sign-in was canceled.");
      error.code = "auth_cancelled";
      throw error;
    },
  });
  await loadPopupScripts(context);
  await new Promise((resolve) => setImmediate(resolve));

  await elements.get("google-sign-in").listeners.get("click")[0]();

  assert.equal(elements.get("auth-view").hidden, false);
  assert.equal(elements.get("google-sign-in").disabled, false);
  assert.equal(
    elements.get("auth-error").textContent,
    "Google sign-in isn't available for your Chrome profile. Please try again, switch to a different profile, or access Cooks as a guest.",
  );
  assert.equal(elements.get("auth-error").hidden, false);
});

test("shows the Google account sign-out action", async () => {
  let signOutCalls = 0;
  const { context, elements } = createPopupHarness({}, "https:", {
    async signOut() {
      signOutCalls += 1;
    },
  });
  await loadPopupScripts(context);
  await new Promise((resolve) => setImmediate(resolve));

  await elements.get("sign-out").listeners.get("click")[0]();

  assert.equal(signOutCalls, 1);
  assert.equal(elements.get("auth-view").hidden, false);
  assert.equal(elements.get("recipe-view").hidden, true);
  assert.doesNotMatch(await readProjectFile("popup.html"), /id="switch-account"/);
});

function createChromeEvent() {
  const listeners = [];
  return {
    addListener(listener) {
      listeners.push(listener);
    },
    dispatch(...args) {
      for (const listener of listeners) {
        listener(...args);
      }
    },
  };
}

test("connects Google identity to the persisted user session", async () => {
  const onMessage = createChromeEvent();
  let persistedProfile;
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({
    chrome,
    console,
    URL,
    identityClient: {
      async signIn() {
        return {
          ok: true,
          data: {
            id: "google-user-123",
            email: "person@example.com",
            name: "Example Person",
            picture: "https://example.test/avatar.jpg",
          },
        };
      },
    },
    userSession: {
      async signIn(profile) {
        persistedProfile = profile;
        return profile;
      },
    },
  });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  let response;

  onMessage.dispatch(
    { type: "COOKS_SIGN_IN" },
    { id: "test-extension" },
    (value) => { response = value; },
  );
  await new Promise((resolve) => setImmediate(resolve));

  const expectedProfile = {
    provider: "google",
    userId: "google-user-123",
    email: "person@example.com",
    name: "Example Person",
    picture: "https://example.test/avatar.jpg",
  };
  assert.deepEqual(JSON.parse(JSON.stringify(persistedProfile)), expectedProfile);
  assert.deepEqual(JSON.parse(JSON.stringify(response)), {
    type: "COOKS_USER_SESSION_RESULT",
    payload: { profile: expectedProfile, userId: "google-user-123" },
  });
});

test("returns Google authentication errors to the popup", async () => {
  const onMessage = createChromeEvent();
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({
    chrome,
    console: { error() {} },
    URL,
    identityClient: {
      async signIn() {
        return {
          ok: false,
          error: {
            code: "auth_cancelled",
            message: "Google sign-in was canceled.",
          },
        };
      },
    },
    userSession: {
      async signIn() {
        assert.fail("A failed Google sign-in must not create a session.");
      },
    },
  });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  let response;

  onMessage.dispatch(
    { type: "COOKS_SIGN_IN" },
    { id: "test-extension" },
    (value) => { response = value; },
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(JSON.parse(JSON.stringify(response)), {
    type: "COOKS_USER_SESSION_RESULT",
    error: {
      code: "auth_cancelled",
      message: "Google sign-in was canceled.",
    },
  });
});

test("signs out locally and clears cached Google tokens", async () => {
  const onMessage = createChromeEvent();
  let sessionSignOuts = 0;
  let googleSignOuts = 0;
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({
    chrome,
    console,
    URL,
    identityClient: {
      async signOut() {
        googleSignOuts += 1;
        return { ok: true };
      },
    },
    userSession: {
      async signOut() {
        sessionSignOuts += 1;
      },
    },
  });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  let response;

  onMessage.dispatch(
    { type: "COOKS_SIGN_OUT" },
    { id: "test-extension" },
    (value) => { response = value; },
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(sessionSignOuts, 1);
  assert.equal(googleSignOuts, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(response)), {
    type: "COOKS_USER_SESSION_RESULT",
    payload: {},
  });
});

test("returns the persisted Google profile to the popup", async () => {
  const onMessage = createChromeEvent();
  const profile = {
    provider: "google",
    userId: "google-user-123",
    email: "person@example.com",
    name: "Example Person",
    picture: null,
  };
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({
    chrome,
    console,
    URL,
    userSession: {
      async getCurrentProfile() {
        return profile;
      },
    },
  });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  let response;

  onMessage.dispatch(
    { type: "COOKS_GET_CURRENT_USER" },
    { id: "test-extension" },
    (value) => { response = value; },
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(JSON.parse(JSON.stringify(response)), {
    type: "COOKS_USER_SESSION_RESULT",
    payload: { userId: profile.userId, profile },
  });
});

test("displays the recipe response in the popup", async () => {
  const recipeResponse = {
    ok: true,
    data: {
      isDish: true,
      confidence: 0.94,
      dishName: "Pad Thai",
      language: "en",
      recipe: {
        ingredients: ["200 g rice noodles", "1 egg"],
        steps: ["Soak the noodles.", "Stir-fry and serve."],
      },
    },
  };
  const { context, elements } = createPopupHarness({ recipeResponse });
  await loadPopupScripts(context);
  await vm.runInContext("loadRecipeResponse()", context);

  assert.equal(elements.get("dish-name").textContent, "Pad Thai");
  assert.deepEqual(
    elements.get("ingredients").children.map((item) => item.textContent),
    ["200 g rice noodles", "1 egg"],
  );
  assert.deepEqual(
    elements.get("instructions").children.map((item) => item.textContent),
    ["Soak the noodles.", "Stir-fry and serve."],
  );
  assert.equal(elements.get("recipe-status").hidden, true);
  assert.equal(elements.get("favorite-button").disabled, true);
});

test("uses a dish-matched Commons image and saves its visible attribution", async () => {
  const commonsImageUrl = "https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b2/Butter_chicken.jpg/600px-Butter_chicken.jpg";
  const sourceUrl = "https://commons.wikimedia.org/wiki/File:Butter_chicken.jpg";
  const searchedUrls = [];
  const { context, elements, storageData } = createPopupHarness(
    {},
    "https:",
    {
      async getCurrentProfile() {
        return {
          provider: "google",
          userId: "user-123",
          email: "person@example.com",
          name: "Example Person",
        };
      },
    },
    async (url) => {
      searchedUrls.push(url);
      return {
        ok: true,
        async json() {
          return {
            query: {
              pages: {
                1: {
                  title: "File:Butter chicken.jpg",
                  imageinfo: [{
                    thumburl: commonsImageUrl,
                    descriptionurl: sourceUrl,
                    extmetadata: {
                      Artist: { value: "<a href=\"https://commons.wikimedia.org\">Photographer</a>" },
                      LicenseShortName: { value: "CC BY-SA 4.0" },
                    },
                  }],
                },
              },
            },
          };
        },
      };
    },
  );
  await loadPopupScripts(context);
  await vm.runInContext(`currentDishData = {
    isDish: true,
    confidence: 0.9,
    dishName: "Butter chicken",
    recipe: { ingredients: ["chicken"], steps: ["Cook the chicken."] }
  }; loadPopupImage()`, context);

  assert.ok(searchedUrls.some((url) =>
    url.includes("gsrsearch=Butter+chicken") &&
    url.includes("gsrlimit=20") &&
    !url.includes("gsrsearch=Butter+chicken+food")
  ));
  assert.equal(elements.get("dish-image").src, commonsImageUrl);
  assert.equal(elements.get("dish-image").alt, "Photo of Butter chicken");
  assert.equal(elements.get("image-credit").href, sourceUrl);
  assert.equal(elements.get("image-credit").textContent, "Photo: Photographer · CC BY-SA 4.0");
  assert.equal(elements.get("image-credit").hidden, false);

  await vm.runInContext("toggleSavedRecipe()", context);
  const savedRecipe = storageData["cooksSavedRecipes:user-123"][0];
  assert.equal(savedRecipe.savedImage, commonsImageUrl);
  assert.equal(savedRecipe.savedImageCredit, "Photo: Photographer · CC BY-SA 4.0");
  assert.equal(savedRecipe.savedImageSource, sourceUrl);
  await vm.runInContext("refreshFavorites()", context);
  assert.equal(elements.get("favorites-list").children[0].children[1].children[1].href, sourceUrl);
});

test("saves a valid dish for the active user and toggles it off", async () => {
  const recipeResponse = {
    ok: true,
    data: {
      isDish: true,
      confidence: 0.94,
      dishName: "Pad Thai",
      language: "en",
      recipe: {
        ingredients: ["200 g rice noodles", "1 egg"],
        steps: ["Soak the noodles.", "Stir-fry and serve."],
      },
    },
  };
  const { context, elements, storageData } = createPopupHarness({ recipeResponse }, "https:", {
    async getCurrentProfile() {
      return {
        provider: "google",
        userId: "user-123",
        email: "person@example.com",
        name: "Example Person",
      };
    },
  });
  await loadPopupScripts(context);
  await vm.runInContext("loadRecipeResponse()", context);

  await vm.runInContext("toggleSavedRecipe()", context);
  const savedKey = "cooksSavedRecipes:user-123";
  assert.equal(storageData[savedKey].length, 1);
  assert.equal(storageData[savedKey][0].dishName, "Pad Thai");
  assert.equal(elements.get("favorite-button").attributes.get("aria-pressed"), "true");
  assert.match(elements.get("save-status").textContent, /added to your favorites/);

  storageData.recipeResponse = {
    ok: true,
    data: {
      ...recipeResponse.data,
      recipe: {
        ingredients: ["200 g rice noodles", "1 egg", "2 tbsp sauce"],
        steps: ["Boil the noodles until tender.", "Whisk the sauce and toss with noodles."],
      },
    },
  };
  await vm.runInContext("loadRecipeResponse()", context);
  await vm.runInContext("toggleSavedRecipe()", context);
  assert.equal(storageData[savedKey].length, 2);
  assert.equal(storageData[savedKey][1].dishName, "Pad Thai");

  storageData.recipeResponse = recipeResponse;
  await vm.runInContext("loadRecipeResponse()", context);
  await vm.runInContext("toggleSavedRecipe()", context);
  assert.equal(storageData[savedKey].length, 1);
  assert.deepEqual(
    Array.from(storageData[savedKey][0].recipe.steps),
    ["Boil the noodles until tender.", "Whisk the sauce and toss with noodles."],
  );
  assert.equal(elements.get("favorite-button").attributes.get("aria-pressed"), "false");
});

test("the preview heart saves the displayed recipe and Favorites opens the saved list", async () => {
  const { context, elements, storageData } = createPopupHarness({}, "chrome-extension:", {
    async getCurrentProfile() {
      return {
        provider: "google",
        userId: "user-123",
        email: "person@example.com",
        name: "Example Person",
      };
    },
  });
  await loadPopupScripts(context);
  await new Promise((resolve) => setImmediate(resolve));
  await vm.runInContext("updateSaveButtonState()", context);

  assert.equal(elements.get("favorite-button").disabled, false);
  await vm.runInContext("toggleSavedRecipe()", context);
  assert.equal(storageData["cooksSavedRecipes:user-123"][0].dishName, "Creamy Tomato Pasta");
  assert.equal(elements.get("favorite-button").attributes.get("aria-pressed"), "true");

  await vm.runInContext("document.getElementById('show-favorites').listeners.get('click')[0]()", context);
  assert.equal(elements.get("favorites-view").hidden, false);
  assert.equal(elements.get("favorites-count").textContent, "1");
});

test("rejects uploaded images over 20 MiB and keeps only one eligible image", async () => {
  const { context, elements } = createPopupHarness();
  await loadPopupScripts(context);
  const fileInput = elements.get("recipe-files");
  fileInput.files = [
    { name: "meal.png", type: "image/png", size: 1024 },
    { name: "too-large.jpg", type: "image/jpeg", size: 20 * 1024 * 1024 + 1 },
    { name: "extra.webp", type: "image/webp", size: 512 },
  ];

  fileInput.dispatch("change");

  assert.deepEqual(fileInput.files.map((file) => file.name), ["meal.png"]);
  assert.match(elements.get("file-selection-status").textContent, /over 20 MiB: too-large\.jpg/);
  assert.match(elements.get("file-selection-status").textContent, /Only one file can be selected/);
});

test("shows a clear no-dish result without leaving the demo recipe visible", async () => {
  const recipeResponse = {
    ok: true,
    data: {
      isDish: false,
      confidence: 0.98,
      dishName: null,
      language: "en",
      recipe: null,
    },
  };
  const { context, elements } = createPopupHarness({ recipeResponse });
  await loadPopupScripts(context);
  await vm.runInContext("loadRecipeResponse()", context);

  assert.equal(elements.get("dish-name").textContent, "No dish found");
  assert.equal(elements.get("recipe-status").hidden, false);
  assert.match(elements.get("recipe-status").textContent, /not identified as a dish/);
  for (const id of [
    "recipe-category",
    "dish-description",
    "recipe-details",
    "ingredients-heading",
    "ingredients",
    "steps-heading",
    "instructions",
    "youtube-link",
    "references-block",
    "footer-note",
  ]) {
    assert.equal(elements.get(id).hidden, true, `Expected #${id} to be hidden`);
  }
  assert.deepEqual(elements.get("ingredients").children, []);
  assert.deepEqual(elements.get("instructions").children, []);
});

test("shows a distinct message when multiple dishes are identified", async () => {
  const recipeResponse = {
    ok: true,
    data: {
      isDish: false,
      confidence: 0.98,
      dishCount: 2,
      dishName: null,
      language: "en",
      recipe: null,
    },
  };
  const { context, elements } = createPopupHarness({ recipeResponse });
  await loadPopupScripts(context);
  await vm.runInContext("loadRecipeResponse()", context);

  assert.equal(elements.get("dish-name").textContent, "Multiple dishes found");
  assert.match(elements.get("recipe-status").textContent, /multiple dishes/);
  assert.equal(elements.get("recipe-details").hidden, true);
});

test("shows malformed successful data as an incomplete result", async () => {
  const recipeResponse = {
    ok: true,
    data: {
      isDish: true,
      dishName: "Soup",
      recipe: { ingredients: ["water"], steps: "not-an-array" },
    },
  };
  const { context, elements } = createPopupHarness({ recipeResponse });
  await loadPopupScripts(context);
  await vm.runInContext("loadRecipeResponse()", context);

  assert.equal(elements.get("dish-name").textContent, "Recipe unavailable");
  assert.equal(elements.get("recipe-status").hidden, false);
  assert.match(elements.get("recipe-status").textContent, /incomplete result/);
  assert.equal(elements.get("ingredients").children.length, 0);
  assert.equal(elements.get("instructions").children.length, 0);
});

test("clears demo recipe details when the API returns an error", async () => {
  const recipeResponse = {
    ok: false,
    error: { code: "bad_response", message: "The service returned invalid data." },
  };
  const { context, elements } = createPopupHarness({ recipeResponse });
  await loadPopupScripts(context);
  await vm.runInContext("loadRecipeResponse()", context);

  assert.equal(elements.get("dish-name").textContent, "Recipe unavailable");
  assert.equal(elements.get("recipe-status").hidden, false);
  assert.match(elements.get("recipe-status").textContent, /bad_response/);
  assert.equal(elements.get("recipe-details").hidden, true);
  assert.equal(elements.get("ingredients-heading").hidden, true);
});

test("displays a selected image and falls back if it fails to load", async () => {
  const { context, elements, imageTag } = createPopupHarness({
    selectedImageUrl: "https://example.test/pad-thai.jpg",
  });
  await loadPopupScripts(context);
  await vm.runInContext("loadPopupImage()", context);

  const image = elements.get("dish-image");
  assert.equal(image.src, "https://example.test/pad-thai.jpg");
  assert.equal(image.alt, "Image selected from a webpage");
  assert.equal(imageTag.textContent, "SELECTED IMAGE");

  image.dispatch("error");
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(image.src, "chrome-extension://test/assets/pasta.svg");
  assert.equal(image.alt, "Illustration of a bowl of tomato pasta");
  assert.ok(["RECIPE IDEA", "PHOTO UNAVAILABLE"].includes(imageTag.textContent));
});

test("refreshes the popup when a new image lookup result is stored", async () => {
  const previousResponse = {
    ok: true,
    data: {
      isDish: true,
      confidence: 0.9,
      dishCount: 1,
      dishName: "Pad Thai",
      language: "th",
      recipe: { ingredients: ["noodles"], steps: ["Cook the noodles."] },
    },
  };
  const nextResponse = {
    ok: true,
    data: {
      isDish: true,
      confidence: 0.92,
      dishCount: 1,
      dishName: "Gobi Manchurian",
      language: "en",
      recipe: { ingredients: ["cauliflower"], steps: ["Fry the cauliflower."] },
    },
  };
  const { context, elements, imageTag, storageData, dispatchStorageChange } =
    createPopupHarness({
      recipeResponse: previousResponse,
      selectedImageUrl: "",
    });
  await loadPopupScripts(context);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(elements.get("dish-name").textContent, "Pad Thai");

  storageData.recipeResponse = nextResponse;
  storageData.selectedImageUrl = "https://example.test/gobi.jpg";
  dispatchStorageChange({
    recipeResponse: { newValue: nextResponse },
    selectedImageUrl: { newValue: storageData.selectedImageUrl },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(elements.get("dish-name").textContent, "Gobi Manchurian");
  assert.equal(elements.get("dish-image").src, "https://example.test/gobi.jpg");
  assert.equal(imageTag.textContent, "SELECTED IMAGE");
});

test("uses the bundled image when no selected image is available", async () => {
  const { context, elements } = createPopupHarness();
  await loadPopupScripts(context);
  await vm.runInContext("loadPopupImage()", context);

  assert.equal(
    elements.get("dish-image").src,
    "chrome-extension://test/assets/pasta.svg",
  );
});

test("exposes an accessible favorite control and core recipe UI", async () => {
  const html = await readProjectFile("popup.html");
  const getButtonAttributes = (id) => {
    const match = html.match(new RegExp(`<button\\b(?=[^>]*\\bid="${id}")[^>]*>`, "s"));
    assert.ok(match, `Expected #${id} button in popup markup`);
    return match[0];
  };

  const button = getButtonAttributes("favorite-button");
  assert.match(button, /type="button"/);
  assert.match(button, /aria-label="Add recipe to favorites"/);
  assert.match(button, /aria-pressed="false"/);
  assert.match(html, /id="show-favorites"[^>]*>\s*Favorites/);
  assert.match(html, /id="continue-as-guest"/);
  assert.doesNotMatch(html, /id="switch-account"/);

  for (const id of [
    "dish-name",
    "dish-image",
    "recipe-status",
    "ingredients",
    "instructions",
  ]) {
    assert.match(html, new RegExp(`\\bid="${id}"`));
  }
});

test("routes selected text into the in-page lookup card", async () => {
  const onInstalled = createChromeEvent();
  const onClicked = createChromeEvent();
  const injectedFiles = [];
  const sentMessages = [];
  const chrome = {
    runtime: {
      onInstalled,
      onMessage: createChromeEvent(),
    },
    contextMenus: {
      onClicked,
      removeAll(callback) { callback(); },
      create() {},
    },
    scripting: {
      async executeScript(options) {
        if (options.files) {
          injectedFiles.push(options.files);
        }
        return [];
      },
    },
    tabs: {
      async sendMessage(tabId, message, options) {
        sentMessages.push({ tabId, message, options });
      },
    },
  };
  const context = vm.createContext({ chrome, console, URL });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });

  onClicked.dispatch(
    { menuItemId: "use-text-in-dishfind", selectionText: "  Pad Thai  " },
    { id: 7, windowId: 2 },
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    JSON.parse(JSON.stringify(injectedFiles)),
    [["render-recipe.js", "shadow-card.js", "lookup.js"]],
  );
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].tabId, 7);
  assert.deepEqual(JSON.parse(JSON.stringify(sentMessages[0].message)), {
    type: "COOKS_SHOW_LOOKUP",
    payload: {
      selectionType: "text",
      fallbackText: "Pad Thai",
      fallbackImageDetails: null,
      imagePermissionGranted: true,
    },
  });
});

test("returns a structured bad-input response for an empty lookup", async () => {
  const onMessage = createChromeEvent();
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({ chrome, console, URL });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  let response;

  onMessage.dispatch(
    { type: "IDENTIFY_DISH_FROM_TEXT", payload: { text: " " } },
    { id: "test-extension", tab: { id: 7 } },
    (value) => { response = value; },
  );

  assert.deepEqual(JSON.parse(JSON.stringify(response)), {
    type: "COOKS_ERROR",
    payload: {
      ok: false,
      error: { code: "bad_input", message: "The text selection is empty." },
    },
  });
});

test("serves a valid recipe cache hit from the active user's scope", async () => {
  const onMessage = createChromeEvent();
  const cachedResponse = {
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
  const storageData = {};
  const cacheLookups = [];
  let geminiCalls = 0;
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    storage: {
      local: {
        async set(values) {
          Object.assign(storageData, values);
        },
      },
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({
    chrome,
    console,
    URL,
    userSession: {
      async getCurrentUser() {
        return "user-123";
      },
    },
    recipeCache: {
      async get(userId, request) {
        cacheLookups.push({ userId, request });
        return cachedResponse;
      },
      async set() {
        assert.fail("A cache hit should not write a new cache entry.");
      },
    },
    geminiClientReady: Promise.resolve(async () => {
      geminiCalls += 1;
      return { ok: true, data: {} };
    }),
  });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  let response;

  onMessage.dispatch(
    { type: "IDENTIFY_DISH_FROM_TEXT", payload: { text: "Pad Thai" } },
    { id: "test-extension", tab: { id: 7 } },
    (value) => { response = value; },
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(JSON.parse(JSON.stringify(cacheLookups)), [{
    userId: "user-123",
    request: { type: "text", text: "Pad Thai" },
  }]);
  assert.equal(geminiCalls, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(response.payload)), cachedResponse);
  assert.deepEqual(JSON.parse(JSON.stringify(storageData.recipeResponse)), cachedResponse);
});

test("fetches and caches a fresh result when the active user's cache misses", async () => {
  const onMessage = createChromeEvent();
  const freshResponse = {
    ok: true,
    data: {
      isDish: false,
      confidence: 0.2,
      dishCount: 0,
      dishName: null,
      language: "en",
      recipe: null,
    },
  };
  const cacheWrites = [];
  let geminiCalls = 0;
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    storage: {
      local: { async set() {} },
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({
    chrome,
    console,
    URL,
    userSession: {
      async getCurrentUser() {
        return "user-456";
      },
    },
    recipeCache: {
      async get() {
        return null;
      },
      async set(userId, request, response) {
        cacheWrites.push({ userId, request, response });
      },
    },
    geminiClientReady: Promise.resolve(async (text) => {
      geminiCalls += 1;
      assert.equal(text, "not a dish");
      return freshResponse;
    }),
  });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  let response;

  onMessage.dispatch(
    { type: "IDENTIFY_DISH_FROM_TEXT", payload: { text: "not a dish" } },
    { id: "test-extension", tab: { id: 7 } },
    (value) => { response = value; },
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(geminiCalls, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(cacheWrites)), [{
    userId: "user-456",
    request: { type: "text", text: "not a dish" },
    response: freshResponse,
  }]);
  assert.deepEqual(JSON.parse(JSON.stringify(response.payload)), freshResponse);
});

test("does not persist recipe cache entries for guest lookups", async () => {
  const onMessage = createChromeEvent();
  const freshResponse = {
    ok: true,
    data: {
      isDish: false,
      confidence: 0.2,
      dishCount: 0,
      dishName: null,
      language: "en",
      recipe: null,
    },
  };
  const storageData = {};
  let geminiCalls = 0;
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    storage: {
      local: {
        async set(values) {
          Object.assign(storageData, values);
        },
      },
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({
    chrome,
    console,
    URL,
    userSession: {
      async getCurrentUser() {
        return "anonymous";
      },
    },
    recipeCache: {
      async get() {
        assert.fail("Guest lookups should bypass the persistent recipe cache.");
      },
      async set() {
        assert.fail("Guest lookups should not write to the persistent recipe cache.");
      },
    },
    geminiClientReady: Promise.resolve(async () => {
      geminiCalls += 1;
      return freshResponse;
    }),
  });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  let response;

  onMessage.dispatch(
    { type: "IDENTIFY_DISH_FROM_TEXT", payload: { text: "not a dish" } },
    { id: "test-extension", tab: { id: 7 } },
    (value) => { response = value; },
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(geminiCalls, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(response.payload)), freshResponse);
  assert.deepEqual(JSON.parse(JSON.stringify(storageData.recipeResponse)), freshResponse);
});

test("does not use a cached image result without image permission", async () => {
  const onMessage = createChromeEvent();
  const storageData = {};
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    storage: {
      local: {
        async set(values) {
          Object.assign(storageData, values);
        },
      },
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({
    chrome,
    console,
    URL,
    userSession: { async getCurrentUser() { return "user-123"; } },
    recipeCache: {
      async get() {
        assert.fail("Image cache must not be checked without permission.");
      },
      async set() {
        assert.fail("Permission errors must not be cached.");
      },
    },
  });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  let response;

  onMessage.dispatch(
    {
      type: "IDENTIFY_DISH_FROM_IMAGE",
      payload: {
        imageUrl: "https://example.test/food.jpg",
        imagePermissionGranted: false,
      },
    },
    { id: "test-extension", tab: { id: 7 } },
    (value) => { response = value; },
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(response.type, "COOKS_ERROR");
  assert.equal(response.payload.error.code, "permission_denied");
  assert.equal(storageData.recipeResponse.error.code, "permission_denied");
});

test("uses the active highlighted text for an in-page lookup request", async () => {
  const messageListeners = createChromeEvent();
  const requests = [];
  const card = {
    open(_data, options) {
      this.openOptions = options;
      this.opened = true;
    },
    isOpen() {
      return this.opened;
    },
    update(data) {
      this.updatedData = data;
    },
    setStatus(message) {
      this.status = message;
    },
  };
  const context = vm.createContext({
    chrome: {
      runtime: {
        onMessage: messageListeners,
        async sendMessage(request) {
          requests.push(request);
          return {
            type: "COOKS_RECIPE_RESULT",
            payload: {
              ok: true,
              data: { isDish: true, dishName: "Pad Thai" },
            },
          };
        },
      },
    },
    window: {
      location: { href: "https://example.test/article" },
      getSelection: () => ({ toString: () => "  Pad Thai  " }),
    },
    __cooksCard: card,
  });
  vm.runInContext(await readProjectFile("lookup.js"), context, {
    filename: "lookup.js",
  });

  messageListeners.dispatch({
    type: "COOKS_SHOW_LOOKUP",
    payload: { selectionType: "text", fallbackText: "fallback text" },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(requests.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0])), {
    type: "IDENTIFY_DISH_FROM_TEXT",
    payload: {
      text: "Pad Thai",
      pageUrl: "https://example.test/article",
    },
  });
  assert.equal(card.openOptions.title, "Pad Thai");
  assert.equal(card.updatedData.dishName, "Pad Thai");
});

test("in-page recipe cards have one wired favorite control", async () => {
  const source = await readProjectFile("shadow-card.js");
  assert.match(source, /id="favorite-button"/);
  assert.match(source, /addEventListener\("click", toggleFavorite\)/);
  assert.doesNotMatch(source, /id="save-button"|class="icon-button save-button"/);
});

test("page recipe cards can query and toggle the signed-in user's favorites", async () => {
  const onMessage = createChromeEvent();
  const storageData = {};
  const profile = {
    provider: "google",
    userId: "google-user-123",
    email: "person@example.com",
    name: "Example Person",
  };
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    storage: {
      local: {
        async get(key) {
          return { [key]: storageData[key] };
        },
        async set(values) {
          Object.assign(storageData, values);
        },
      },
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({
    chrome,
    console,
    URL,
    userSession: {
      async getCurrentProfile() {
        return profile;
      },
    },
  });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  const dishData = {
    isDish: true,
    confidence: 0.94,
    dishName: "Pad Thai",
    recipe: {
      ingredients: ["200 g rice noodles"],
      steps: ["Cook the noodles."],
    },
  };
  const send = (type) => new Promise((resolve) => {
    onMessage.dispatch(
      { type, payload: { dishData, imageUrl: "https://example.test/pad-thai.jpg" } },
      { id: "test-extension", tab: { id: 7 } },
      resolve,
    );
  });

  assert.deepEqual(
    JSON.parse(JSON.stringify(await send("COOKS_GET_FAVORITE_STATE"))),
    {
      type: "COOKS_FAVORITE_RESULT",
      payload: { authenticated: true, isFavorite: false },
    },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(await send("COOKS_TOGGLE_FAVORITE"))),
    {
      type: "COOKS_FAVORITE_RESULT",
      payload: { authenticated: true, isFavorite: true },
    },
  );
  const savedRecipes = storageData["cooksSavedRecipes:google-user-123"];
  assert.equal(savedRecipes.length, 1);
  assert.equal(savedRecipes[0].savedImage, "https://example.test/pad-thai.jpg");
  assert.deepEqual(
    JSON.parse(JSON.stringify(await send("COOKS_GET_FAVORITE_STATE"))),
    {
      type: "COOKS_FAVORITE_RESULT",
      payload: { authenticated: true, isFavorite: true },
    },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(await send("COOKS_TOGGLE_FAVORITE"))),
    {
      type: "COOKS_FAVORITE_RESULT",
      payload: { authenticated: true, isFavorite: false },
    },
  );
  assert.equal(storageData["cooksSavedRecipes:google-user-123"].length, 0);
});

test("page recipe cards do not save favorites for guests", async () => {
  const onMessage = createChromeEvent();
  const chrome = {
    runtime: {
      id: "test-extension",
      onInstalled: createChromeEvent(),
      onMessage,
    },
    storage: {
      local: {
        async get() {
          assert.fail("Guest favorite actions must not read saved recipes.");
        },
        async set() {
          assert.fail("Guest favorite actions must not save recipes.");
        },
      },
    },
    contextMenus: {
      onClicked: createChromeEvent(),
      removeAll(callback) { callback(); },
      create() {},
    },
  };
  const context = vm.createContext({
    chrome,
    console,
    URL,
    userSession: {
      async getCurrentProfile() {
        return null;
      },
    },
  });
  vm.runInContext(await readProjectFile("background.js"), context, {
    filename: "background.js",
  });
  const dishData = {
    isDish: true,
    confidence: 0.94,
    dishName: "Pad Thai",
    recipe: { ingredients: ["noodles"], steps: ["Cook the noodles."] },
  };
  const response = await new Promise((resolve) => {
    onMessage.dispatch(
      { type: "COOKS_TOGGLE_FAVORITE", payload: { dishData } },
      { id: "test-extension", tab: { id: 7 } },
      resolve,
    );
  });

  assert.equal(response.type, "COOKS_FAVORITE_RESULT");
  assert.equal(response.error.code, "auth_required");
});

test("shows a structured generic error when the service worker disconnects", async () => {
  const messageListeners = createChromeEvent();
  const messages = [];
  const card = {
    open(_data, options) {
      this.openOptions = options;
      this.opened = true;
    },
    isOpen() {
      return this.opened;
    },
    showMessage(message) {
      messages.push(message);
    },
  };
  const context = vm.createContext({
    chrome: {
      runtime: {
        onMessage: messageListeners,
        async sendMessage() {
          throw new Error("The service worker stopped before replying.");
        },
      },
    },
    window: {
      location: { href: "https://example.test/article" },
      getSelection: () => ({ toString: () => "sushi" }),
    },
    __cooksCard: card,
  });
  vm.runInContext(await readProjectFile("lookup.js"), context, {
    filename: "lookup.js",
  });

  messageListeners.dispatch({
    type: "COOKS_SHOW_LOOKUP",
    payload: { selectionType: "text", fallbackText: "sushi" },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(card.openOptions.loading, true);
  assert.deepEqual(messages, [
    "Cooks could not complete this lookup. Please try again. (client_unavailable)",
  ]);
});

test("shows a generic error when a lookup message returns no response", async () => {
  const messageListeners = createChromeEvent();
  const messages = [];
  const card = {
    open() { this.opened = true; },
    isOpen() { return this.opened; },
    showMessage(message) { messages.push(message); },
  };
  const context = vm.createContext({
    chrome: {
      runtime: {
        onMessage: messageListeners,
        async sendMessage() {
          return undefined;
        },
      },
    },
    window: {
      location: { href: "https://example.test/article" },
      getSelection: () => ({ toString: () => "sushi" }),
    },
    __cooksCard: card,
  });
  vm.runInContext(await readProjectFile("lookup.js"), context, {
    filename: "lookup.js",
  });

  messageListeners.dispatch({
    type: "COOKS_SHOW_LOOKUP",
    payload: { selectionType: "text", fallbackText: "sushi" },
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(messages, [
    "Cooks could not complete this lookup. Please try again. (client_unavailable)",
  ]);
});
