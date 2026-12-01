# Info about Gemini API and Google OAuth

# Gemini API Integration (PBIs 4, 6, and 10)

The background client exports `detectDishFromText(selectedText)`. When a text selection is chosen from the context menu, `background.js` calls the Gemini client, stores the result, and displays the dish name, ingredients, and steps.

Image selections use a Gemini multimodal request. The extension asks for access to the selected image's website only when needed; denying access prevents the image download. Some sites may still reject extension requests or hotlinking, in which case the extension reports an image-fetch error.

The popup's file picker is currently a UI placeholder: users can choose one file or drop files onto the Add files button. It accepts only one JPEG, PNG, WebP, HEIC, or HEIF image up to 20 MiB, rejects other types, oversized files, and any additional files, and shows selection/rejection status locally. Files are not sent out to Gemini yet.

For image selections, the background reads the clicked image element's intrinsic dimensions in the frame where it was clicked and includes its width, height, and alt text in the request package. It rejects images whose dimensions cannot be verified, exceed 8,192 pixels on either side, or exceed 40 megapixels total. Downloaded images are capped at 13 MiB, must have a supported MIME type, and the complete lookup (including image download and Gemini call) has one 20-second timeout that aborts the active request. The API request is kept below 19 MiB to stay within Gemini's 20 MB inline-data limit.

Gemini returns a `dishCount` in the shared result: 0 means no identifiable dish, 1 means one dish, and 2 or more means multiple dishes. Only a single dish above the confidence threshold receives a recipe. Text results are instructed to preserve the input's script, romanization, accents, and mixed-script spelling, and return a lowercase two-letter ISO 639-1 language code. Recognized language names and regional codes are normalized to their two-letter code; unsupported codes or malformed dish counts are rejected. The in-page card displays a generic error if the service worker disconnects or does not reply, so its loading indicator ends. Model identification may still be wrong, especially for rare dishes or unclear images.

The Gemini client is created in `service-worker.js` with the local API key. Its `createGeminiClient` factory also accepts an injected `fetchImpl`, allowing tests to exercise the response handling without making live API calls.
The client uses Gemini 3.1 Flash-Lite (`gemini-3.1-flash-lite`, https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite) with the Gemini [generateContent API](https://ai.google.dev/api/generate-content).

1. Create a Gemini API key in Google AI Studio.
2. Copy config.example.js to config.js in the project root.
3. Replace YOUR_GEMINI_API_KEY in config.js with your key. (gitignore, do not commit)
4. Open chrome://extensions and enable Developer mode.
5. Select Load unpacked and choose this project folder.
6. On the Cooks extension card, open the service worker's Inspect console if you want to test the Gemini client directly.
7. Run these examples in that console:

   // await detectDishFromText("sushi");
   // Expected output: { ok: true, data: { isDish: true, confidence: 0.9, ... } }

   // await detectDishFromText("hello world");
   // Expected output: { ok: true, data: { isDish: false, dishName: null, recipe: null, ... } }

   // Try a fragment or unclear food reference to check the threshold behavior.
   // Results below confidence 0.75 are returned with isDish: false.
   // await detectDishFromText("sauce");

   // await detectDishFromText("");
   // Expected output: { ok: false, error: { code: "bad_input", ... } }


The client has a 20-second timeout for the complete lookup. It never logs the API key or the
selected text, and returns custom results for:
- invalid input
- network errors
- timeouts
- HTTP errors
- unusable Gemini responses

The business logic classifies a result as a dish only when Gemini reports
`isDish: true`, exactly one dish, and normalized confidence at least
`DISH_CONFIDENCE_THRESHOLD` (`0.75`). Lower-confidence dish guesses are returned
as `isDish: false` with a null dish name and recipe. The application receives
the classification, confidence, dish count, language code, dish name, and recipe in the
`COOKS_RECIPE_RESULT` message and the stored `recipeResponse`.
The popup and in-page card show a clear no-dish or unavailable-result message
and hide recipe details for non-dish, malformed, or failed responses.

The popup's heart button stores valid generated dishes in `chrome.storage.local`
under a user-specific `cooksSavedRecipes:<userId>` key. Saved entries include
the dish result, its displayed image, and a `savedAt` timestamp. The Favorites
view shows a thumbnail and dish name; its arrow opens the saved recipe details.
Recipes remain on this device and are not synchronized to a server.
When no webpage image was selected, the popup searches Wikimedia Commons using
the dish name and displays an available matching photo with its creator/license
credit. Newly saved favorites retain that photo and its credit. If the search
fails or finds no suitable image, the bundled illustration remains as a
fallback. The dish name is sent to Wikimedia Commons as the search query.

Sign in with the Google account button in the popup. The service worker uses
`chrome.identity.getAuthToken()` and Google's user-info endpoint to obtain a
validated profile; no Google password is handled or stored by Cooks. The
manifest OAuth client ID must be configured for this Chrome extension's ID in
Google Cloud Console. The active Google profile is stored locally so the
session persists when the popup is reopened. Signing out clears the local
session and the extension's cached Google tokens. Recipe favorites remain on
this device and are scoped to the Google user ID.

The popup sends sign-in, current-user, and sign-out requests to the service
worker through `CooksUserSession`. The background validates the Google profile
before persisting it and returns structured authentication errors to the
popup.

Successful text and image lookups are cached locally for 24 hours. Cache
entries are validated for age and recipe response shape before use; expired or
malformed entries are discarded and fetched again. Cache keys are hashed and
scoped to the active user (including the anonymous user), and image permission
is checked before a cached image result can be used.

Run the full automated test suite without calling the API:

```sh
node --test tests/*.test.mjs
```
