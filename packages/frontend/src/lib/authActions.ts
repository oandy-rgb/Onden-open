// better-auth's client, for what only the sign-in form does (sign in, sign up,
// a provider's redirect). Loaded on the first of those (lib/auth-client), so it
// stays out of the boot JS; reading the session and signing out are
// lib/sessionStore.
import { createAuthClient } from "better-auth/client";
import { authBaseUrl } from "./authUrl";

export const actionsClient = createAuthClient({ baseURL: authBaseUrl() });
