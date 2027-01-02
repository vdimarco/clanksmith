// Link preview tags for the public pages the Worker builds.
// The static pages carry the same tags. site/design.test.mjs checks that they all name one picture.
export const SHARE_IMAGE = "https://clanksmith.com/og.jpg?v=2";

const esc = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function shareTags({ title, description, url }) {
  return `<meta property="og:type" content="website">
<meta property="og:site_name" content="Clanksmith">
<meta property="og:url" content="${esc(url)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="${SHARE_IMAGE}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Clanksmith. Post a job on X. Pay when it passes.">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@clanksmith">`;
}
