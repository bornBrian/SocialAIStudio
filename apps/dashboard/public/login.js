const form = document.getElementById("login-form");
const password = document.getElementById("password");
const submit = document.getElementById("login-submit");
const errorNode = document.getElementById("login-error");

function csrfToken() {
  const match = document.cookie.match(/(?:^|; )studio_csrf=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

function showError(message) {
  errorNode.textContent = message;
  errorNode.hidden = false;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  errorNode.hidden = true;
  submit.disabled = true;
  submit.textContent = "Signing in…";

  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken() },
      body: JSON.stringify({ password: password.value }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      showError(data?.error ?? `Sign-in failed (${response.status}).`);
      return;
    }
    window.location.assign("/");
  } catch (error) {
    showError(`The server could not be reached: ${error.message}`);
  } finally {
    submit.disabled = false;
    submit.textContent = "Sign in";
  }
});
