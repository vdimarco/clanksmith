export const APPIMAGE_COMMAND = "chmod +x ~/Downloads/Guild-Doctor-linux-x86_64.AppImage && ~/Downloads/Guild-Doctor-linux-x86_64.AppImage";

export function fallbackCopy(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.width = "1px";
  area.style.height = "1px";
  area.style.padding = "0";
  area.style.border = "0";
  area.style.opacity = "0";
  area.style.fontSize = "16px";
  document.body.appendChild(area);
  const selection = document.getSelection();
  const previous = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
  area.focus();
  area.select();
  area.setSelectionRange(0, area.value.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  area.remove();
  if (previous && selection) {
    selection.removeAllRanges();
    selection.addRange(previous);
  }
  return ok;
}

export function copyText(text) {
  const ios = typeof navigator !== "undefined" && /iP(ad|hone|od)/.test(navigator.userAgent || "");
  let pending = null;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      pending = navigator.clipboard.writeText(text);
    }
  } catch { pending = null; }
  if (!pending) return Promise.resolve(fallbackCopy(text));
  if (ios) {
    const ok = fallbackCopy(text);
    return pending.then(() => true).catch(() => ok);
  }
  return pending.then(() => true).catch(() => fallbackCopy(text));
}

function flash(button, status, idle) {
  button.textContent = "Copied";
  if (status) status.textContent = "Copied";
  setTimeout(() => {
    button.textContent = idle;
    if (status) status.textContent = "";
  }, 2000);
}

export function bindCopyButtons(root = document) {
  root.querySelectorAll("[data-copy-linux]").forEach((button) => {
    if (button.dataset.copyBound) return;
    button.dataset.copyBound = "yes";
    const note = button.closest(".linux-note");
    const command = note?.querySelector(".linux-command")?.textContent || APPIMAGE_COMMAND;
    const status = note?.querySelector("[data-linux-copy]");
    button.addEventListener("click", () => {
      copyText(command).then((ok) => {
        if (!ok) {
          if (status) status.textContent = "Select the command and copy it.";
          return;
        }
        flash(button, status, "Copy AppImage command");
      });
    });
  });
}

if (typeof document !== "undefined") {
  const boot = () => bindCopyButtons(document);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
}
