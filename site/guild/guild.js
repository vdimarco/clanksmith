const form = document.querySelector("#guild-form");
const panel = document.querySelector("#guild-panel");
const success = document.querySelector("#guild-success");
const status = document.querySelector("#guild-status");
const button = form?.querySelector("button[type=submit]");

const params = new URLSearchParams(location.search);
if (form) {
  for (const name of ["utm_source", "utm_medium", "utm_campaign", "utm_content"]) {
    const input = form.querySelector(`[name="${name}"]`);
    const value = params.get(name);
    if (input && value) input.value = value.slice(0, 120);
  }
}

function showSuccess() {
  if (panel) panel.hidden = true;
  if (!success) return;
  success.hidden = false;
  success.tabIndex = -1;
  success.focus();
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (status) {
    status.textContent = "";
    status.classList.remove("is-error");
  }
  if (button) button.disabled = true;
  try {
    const response = await fetch("/guild", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) {
      if (status) {
        status.textContent = data.message || "Something went wrong. Try again.";
        status.classList.add("is-error");
        status.focus();
      }
      if (button) button.disabled = false;
      return;
    }
    showSuccess();
  } catch {
    if (status) {
      status.textContent = "Something went wrong. Try again.";
      status.classList.add("is-error");
      status.focus();
    }
    if (button) button.disabled = false;
  }
});
