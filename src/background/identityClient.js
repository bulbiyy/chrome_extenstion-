const USER_INFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";

function failure(code, message) {
  return { ok: false, error: { code: code, message: message } };
}

function parseGoogleProfile(profile) {
  if (profile === null ||
    typeof profile !== "object" ||
    typeof profile.sub !== "string" ||
    profile.sub.trim() === "" ||
    typeof profile.email !== "string" ||
    profile.email.trim() === "" ||
    typeof profile.name !== "string" ||
    profile.name.trim() === "" ||
    !(typeof profile.picture === "string" || profile.picture == null) ) {
    return null;
  }

  return {
    id: profile.sub,
    email: profile.email,
    name: profile.name,
    picture: profile.picture || null,
  };
}

export function createIdentityClient(options) {
  if (typeof options === "undefined") {
    options = {};
  }
  let identityApi = globalThis.chrome && globalThis.chrome.identity;
  let fetchFunction = globalThis.fetch;
  if (typeof options.identityApi !== "undefined") {
    identityApi = options.identityApi;
  }
  if (typeof options.fetchImpl !== "undefined") {
    fetchFunction = options.fetchImpl;
  }
  let cachedToken = null;

  return {
    signIn: async function () {
      if (!identityApi || typeof identityApi.getAuthToken !== "function") {
        return failure(
          "auth_error",
          "Google sign-in is unavailable for this extension.",
        );
      }

      let token;
      try {
        const tokenResult = await identityApi.getAuthToken({
          interactive: true,
        });
        if (typeof tokenResult === "string") {
          token = tokenResult;
        } else if (tokenResult && typeof tokenResult.token === "string") {
          token = tokenResult.token;
        }
        if (typeof token !== "string" || token === "") {
          return failure("auth_error", "Google did not return an access token.");
        }
        cachedToken = token;
      } catch (error) {
        let errorMessage = "";
        if (error && typeof error.message === "string") {
          errorMessage = error.message.toLowerCase();
        }
        if (
          errorMessage.includes("user did not approve") ||
          errorMessage.includes("user canceled") ||
          errorMessage.includes("user cancelled") ||
          errorMessage.includes("user denied")
        ) {
          return failure("auth_cancelled", "Google sign-in was canceled.");
        }
        return failure("auth_error", "Google sign-in failed.");
      }

      try {
        const response = await fetchFunction(USER_INFO_URL, {
          headers: { Authorization: "Bearer " + token },
        });
        if (!response.ok) {
          return failure(
            "profile_error",
            "Google could not return the signed-in profile.",
          );
        }

        const googleProfile = parseGoogleProfile(await response.json());
        if (!googleProfile) {
          return failure(
            "bad_response",
            "Google returned an invalid profile.",
          );
        }

        return { ok: true, data: googleProfile };
      } catch {
        return failure(
          "profile_error",
          "Could not return the Google profile.",
        );
      }
    },

    signOut: async function () {
      if (!identityApi) {
        return failure("auth_error", "Google sign-out is unavailable.");
      }

      try {
        if (typeof identityApi.clearAllCachedAuthTokens === "function") {
          await identityApi.clearAllCachedAuthTokens();
        } else if (
          cachedToken &&
          typeof identityApi.removeCachedAuthToken === "function"
        ) {
          await identityApi.removeCachedAuthToken({ token: cachedToken });
        } else {
          return failure(
            "auth_error",
            "Google sign-out is unavailable in this browser.",
          );
        }

        cachedToken = null;
        return { ok: true };
      } catch {
        return failure("auth_error", "Could not clear the Google sign-in session.");
      }
    },
  };
}
