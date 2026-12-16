export function linuxDesktopFile(appimage) {
  return [
    "[Desktop Entry]",
    "Name=Guild Doctor",
    "Exec=\"" + appimage + "\" %u",
    "Type=Application",
    "MimeType=x-scheme-handler/clanksmith-guild-doctor;",
    "",
  ].join("\n");
}

export function stripAppImageLibraryPath(value, appdir) {
  if (!value || !appdir) return value || "";
  const drop = String(appdir).replace(/\/$/, "") + "/usr/lib";
  return String(value).split(":").filter((part) => part && part !== drop).join(":");
}
