import { recentCampaignTags } from "./campaign-capture.js";

const form = document.querySelector("#guild-form");
if (form) {
  const params = new URLSearchParams(location.search);
  const fields = ["utm_source", "utm_medium", "utm_campaign", "utm_content"];
  const previous = fields.some(key => params.has(key)) ? {} : recentCampaignTags(window);
  for (const key of fields) {
    const field = form.querySelector('[name="' + key + '"]');
    const value = params.get(key) || previous[key];
    if (field && value) field.value = value;
  }
  const status = document.querySelector("#guild-status");
  const check = document.querySelector("#guild-check");
  const card = document.querySelector("#guild-form-card");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "";
    status.classList.remove("is-error");
    const button = form.querySelector("button");
    button.disabled = true;
    const body = new URLSearchParams();
    for (const [key, value] of new FormData(form).entries()) {
      if (typeof value === "string") body.append(key, value);
    }
    try {
      const response = await fetch("/guild", {
        method: "POST",
        body,
        headers: { accept: "application/json" },
      });
      let payload = {};
      try { payload = await response.json(); } catch { payload = {}; }
      if (!response.ok || !payload.ok) {
        status.textContent = payload.error || "Something went wrong. Try again.";
        status.classList.add("is-error");
        button.disabled = false;
        return;
      }
      card.hidden = true;
      check.hidden = false;
      if (payload.sent) document.dispatchEvent(new Event("guild-signin-link-sent"));
      const link = document.querySelector("#guild-dev-link");
      if (link && payload.devLink) {
        link.href = payload.devLink;
        link.hidden = false;
      }
      check.focus();
    } catch {
      status.textContent = "Something went wrong. Try again.";
      status.classList.add("is-error");
      button.disabled = false;
    }
  });
}
