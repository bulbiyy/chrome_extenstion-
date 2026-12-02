async function sendUserSessionMessage(type, payload) {
  let response;
  try {
    let request = { type: type };
    if (payload !== undefined) {
      request = { type: type, payload: payload };
    }
    response = await chrome.runtime.sendMessage(request);
  } catch (error) {
    let message = "The user session request could not be completed.";
    if (error && error.message) {
      message = error.message;
    }
    throw new Error(message);
  }

  if (!response || response.type !== "COOKS_USER_SESSION_RESULT") {
    throw new Error("The user session request could not be completed.");
  }
  if (response.error) {
    let message = "The user session request failed.";
    if (response.error.message) {
      message = response.error.message;
    }
    const error = new Error(message);
    error.code = response.error.code || "session_error";
    throw error;
  }

  if (response.payload) {
    return response.payload;
  }
  return {};
}

globalThis.CooksUserSession = {
  signIn: async function () {
    const result = await sendUserSessionMessage("COOKS_SIGN_IN");
    if (!result.profile) {
      throw new Error("Google sign-in did not return a user profile.");
    }
    return result.profile;
  },

  getCurrentUser: async function () {
    const result = await sendUserSessionMessage("COOKS_GET_CURRENT_USER");
    if (result.userId) {
      return result.userId;
    }
    return "anonymous";
  },

  getCurrentProfile: async function () {
    const result = await sendUserSessionMessage("COOKS_GET_CURRENT_USER");
    if (result.profile) {
      return result.profile;
    }
    return null;
  },

  signOut: async function () {
    await sendUserSessionMessage("COOKS_SIGN_OUT");
  },
};
