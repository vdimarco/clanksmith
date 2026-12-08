// Privy embedded wallet on the signed-in Guild desk. The app id is public.
// The access token is posted to the Guild and is not written into the page.

const root = document.querySelector("#magic-wallet");
if (root) {
  const appId = root.dataset.appId || "";
  const email = root.dataset.email || "";
  const clientId = root.dataset.clientId || "";
  const status = document.createElement("p");
  status.className = "meta";
  status.setAttribute("role", "status");
  root.append(status);

  const form = document.createElement("form");
  form.className = "stack";
  const codeLabel = document.createElement("label");
  codeLabel.textContent = "Email code";
  const code = document.createElement("input");
  code.name = "code";
  code.inputMode = "numeric";
  code.autocomplete = "one-time-code";
  code.maxLength = 8;
  code.required = true;
  codeLabel.append(code);
  const send = document.createElement("button");
  send.className = "btn";
  send.type = "button";
  send.textContent = "Email a code to my Guild address";
  const submit = document.createElement("button");
  submit.className = "btn hot";
  submit.type = "submit";
  submit.textContent = "Create magic wallet";
  form.append(codeLabel, send, submit);
  root.append(form);

  let privy = null;

  async function client() {
    if (privy) return privy;
    const sdk = await import("https://esm.sh/@privy-io/js-sdk-core@0.58.2");
    const Privy = sdk.default || sdk.Privy;
    const Storage = sdk.LocalStorage;
    privy = new Privy({ appId, ...(clientId ? { clientId } : {}), storage: new Storage() });
    await privy.initialize();
    const iframe = document.createElement("iframe");
    iframe.hidden = true;
    iframe.title = "Privy wallet";
    if (privy.embeddedWallet?.getURL) iframe.src = privy.embeddedWallet.getURL();
    root.append(iframe);
    if (iframe.contentWindow && privy.setMessagePoster) privy.setMessagePoster(iframe.contentWindow);
    window.addEventListener("message", (event) => {
      if (!iframe.contentWindow || event.source !== iframe.contentWindow) return;
      const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      privy.embeddedWallet?.onMessage?.(data);
    });
    return privy;
  }

  function say(message) {
    status.textContent = message;
  }

  send.addEventListener("click", async () => {
    send.disabled = true;
    try {
      const api = await client();
      await api.auth.email.sendCode(email);
      say("Check " + email + " for the code. That address has to match this Guild membership.");
    } catch {
      say("The wallet login could not send a code. Try again in a moment.");
    } finally {
      send.disabled = false;
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const api = await client();
      await api.auth.email.loginWithCode(email, code.value.trim());
      const user = await api.user?.get?.();
      const accounts = user?.linked_accounts || user?.linkedAccounts || [];
      const embedded = accounts.some((account) => account?.type === "wallet" && (account.wallet_client_type === "privy" || account.connector_type === "embedded"));
      if (!embedded) {
        if (typeof api.embeddedWallet?.createEthereumWallet === "function") await api.embeddedWallet.createEthereumWallet();
        else await api.embeddedWallet.create({});
      }
      const accessToken = await api.getAccessToken();
      const response = await fetch("/guild/wallet", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ access_token: accessToken }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) {
        say(body.error || "The Guild could not save that wallet.");
        return;
      }
      say("Magic wallet saved. Payouts use " + body.payout + ".");
      code.value = "";
    } catch {
      say("The magic wallet could not be created. You can paste an external address instead.");
    } finally {
      submit.disabled = false;
    }
  });
}
