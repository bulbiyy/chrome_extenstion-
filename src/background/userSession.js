export const ANONYMOUS_USER = "anonymous";

const PROFILE_KEY = "userProfile";
const SESSION_MARKER_KEY = "sessionMarker";

export function createUserSession(storage) {
  async function getCurrentProfile() {
    const stored = await storage.get([PROFILE_KEY, SESSION_MARKER_KEY]);
    const profile = stored[PROFILE_KEY];
    if (
      stored[SESSION_MARKER_KEY] !== true ||
      profile?.provider !== "google" ||
      typeof profile.userId !== "string" ||
      profile.userId.trim() === "" ||
      typeof profile.email !== "string" ||
      typeof profile.name !== "string"
    ) {
      return null;
    }

    return {
      provider: "google",
      userId: profile.userId,
      email: profile.email,
      name: profile.name,
      picture: typeof profile.picture === "string" ? profile.picture : null,
    };
  }

  return {
    async signIn(profile) {
      if (
        profile === null ||
        typeof profile !== "object" ||
        Array.isArray(profile) ||
        profile.provider !== "google" ||
        typeof profile.userId !== "string" ||
        profile.userId.trim() === "" ||
        typeof profile.email !== "string" ||
        profile.email.trim() === "" ||
        typeof profile.name !== "string" ||
        profile.name.trim() === ""
      ) {
        throw new TypeError("A valid Google profile is required.");
      }

      const userProfile = {
        provider: "google",
        userId: profile.userId.trim(),
        email: profile.email.trim(),
        name: profile.name.trim(),
        picture: typeof profile.picture === "string" ? profile.picture : null,
      };
      await storage.set({
        [PROFILE_KEY]: userProfile,
        [SESSION_MARKER_KEY]: true,
      });
      return userProfile;
    },

    async getCurrentUser() {
      const profile = await getCurrentProfile();
      return profile?.userId || ANONYMOUS_USER;
    },

    getCurrentProfile,

    async signOut() {
      await storage.remove([
        PROFILE_KEY,
        SESSION_MARKER_KEY,
        "selectedText",
        "selectedImageUrl",
        "recipeResponse",
      ]);
    },
  };
}
