async function sendUserSessionMessage(type, payload) {
  let response;
  try {
    const request = payload === undefined ? { type } : { type, payload };
    response = await chrome.runtime.sendMessage(request);
  } catch (error) {
    const message = error?.message || "The user session request could not be completed.";
    throw new Error(message);
  }

  if (!response || response.type !== "COOKS_USER_SESSION_RESULT") {
    throw new Error("The user session request could not be completed.");
  }
  if (response.error) {
    const error = new Error(response.error.message || "The user session request failed.");
    error.code = response.error.code || "session_error";
    throw error;
  }

  return response.payload || {};
}

globalThis.CooksUserSession = {
  async signIn() {
    const result = await sendUserSessionMessage("COOKS_SIGN_IN");
    if (!result.profile) {
      throw new Error("Google sign-in did not return a user profile.");
    }
    return result.profile;
  },

  async getCurrentUser() {
    const result = await sendUserSessionMessage("COOKS_GET_CURRENT_USER");
    return result.userId || "anonymous";
  },

  async getCurrentProfile() {
    const result = await sendUserSessionMessage("COOKS_GET_CURRENT_USER");
    return result.profile || null;
  },

  async signOut() {
    await sendUserSessionMessage("COOKS_SIGN_OUT");
  },
};
