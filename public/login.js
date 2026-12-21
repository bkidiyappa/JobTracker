const messages = {
  not_configured: "Google sign-in is not configured yet. Add a client id and secret to auth.json, then restart the app.",
  disabled: "This account is disabled. Ask an admin to enable it.",
  unverified: "Google did not provide a verified email for this account.",
  denied: "Google sign-in was cancelled.",
  failed: "Google sign-in failed. Try again.",
};

const error = new URLSearchParams(location.search).get("error");
const status = document.querySelector("#login-error");
if (error) status.textContent = messages[error] || messages.failed;

const me = await fetch("/api/me");
if (me.ok) location.replace("/");
