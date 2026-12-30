// Inline line icons keep the desktop UI usable offline.
const paths = {
  briefcase: "M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M4 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM2 12h20M12 12v2",
  code: "m7 6-6 6 6 6m10-12 6 6-6 6M14 4l-4 16",
  paper: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h6",
  search: "M17 17l5 5M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  shield: "M12 2 3 6v5c0 5 4 9 9 11 5-2 9-6 9-11V6zM8 12l3 3 5-6",
  trophy: "M6 4h12v4c0 9-12 9-12 0zM6 6H2q0 6 6 6M18 6h4q0 6-6 6M12 15v4m-4 2h8m-6-2h4",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  settings: "M3 6h8m5 0h5M3 18h5m5 0h8M3 12h2m5 0h11M11 6a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M5 12a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M8 18a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0",
  external: "M7 17 19 5M8 5h11v11", arrow: "M3 12h17M14 5l7 7-7 7", chevron: "m9 6 6 6-6 6",
  layers: "M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5",
  play: "M6 4v16l14-8z", edit: "M4 15 16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1zM14 5l5 5",
  history: "M3 11a9 9 0 1 1 2.5 7M3 4v7h6M12 7v6l3 2",
  clock: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M12 6.5V12l3 2",
  refresh: "M3 11a9 9 0 0 1 15-6l3 3M21 3v5h-5M21 13a9 9 0 0 1-15 6l-3-3M3 21v-5h5",
  hide: "M3 15v4a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-4M12 3v12m-5-5 5 5 5-5",
  monitor: "M4 3h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M12 17v4m-4 0h8",
  account: "M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a8 5 0 0 1 16 0v2",
  x: "m6 6 12 12M18 6 6 18", ok: "m5 12 5 5 9-10", warn: "M12 5v8m0 5v.5",
  fail: "m6 6 12 12M18 6 6 18", radio: "M12 10a2 2 0 1 1 0 4 2 2 0 1 1 0-4M8 7a7 7 0 0 0 0 10M16 7a7 7 0 0 1 0 10M5 4a11 11 0 0 0 0 16M19 4a11 11 0 0 1 0 16",
};
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const path = document.createElementNS(svg.namespaceURI, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}
for (const element of document.querySelectorAll("i[data-icon]")) element.replaceWith(icon(element.dataset.icon));
