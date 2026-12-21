export function googleAuthUrl({ clientId, redirectUri, state }) {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

export async function exchangeGoogleCode({ clientId, clientSecret, code, redirectUri }) {
  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  if (!tokenResponse.ok) {
    throw new Error("Google sign-in failed.");
  }
  const token = await tokenResponse.json();
  if (!token.access_token) throw new Error("Google sign-in failed.");
  const profileResponse = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  if (!profileResponse.ok) throw new Error("Google sign-in failed.");
  const profile = await profileResponse.json();
  const verified = profile.email_verified === true || profile.email_verified === "true";
  return {
    sub: String(profile.sub || ""),
    email: String(profile.email || ""),
    name: String(profile.name || ""),
    picture: String(profile.picture || ""),
    emailVerified: verified,
  };
}
