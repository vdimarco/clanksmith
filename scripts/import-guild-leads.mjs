// Turn a local leads file into the admin import body.
// The default is a dry run on stdout. It does not open a network connection.
// --send posts to GUILD_IMPORT_URL. clanksmith.com is refused unless you pass --allow-prod.
// CI should not pass --send.

import { readFile } from "node:fs/promises";

const args = process.argv.slice(2);
const send = args.includes("--send");
const allowProd = args.includes("--allow-prod");
const file = args.find((arg) => !arg.startsWith("--"));

if (!file) {
  console.error("Usage: node scripts/import-guild-leads.mjs leads.json [--send] [--allow-prod]");
  process.exit(1);
}

const parsed = JSON.parse(await readFile(file, "utf8"));
const leads = Array.isArray(parsed) ? parsed : parsed.leads;
if (!Array.isArray(leads)) {
  console.error("The file must be a leads array, or an object with a leads array.");
  process.exit(1);
}

const body = { leads, dryRun: !send };
if (!send) {
  console.log(JSON.stringify(body, null, 2));
  console.log("Dry run only. Nothing was sent. Pass --send with GUILD_IMPORT_URL and X_REVIEW_TOKEN to post. Production hosts need --allow-prod.");
  process.exit(0);
}

const target = process.env.GUILD_IMPORT_URL || "";
const token = process.env.X_REVIEW_TOKEN || "";
if (!target || !token) {
  console.error("Set GUILD_IMPORT_URL and X_REVIEW_TOKEN.");
  process.exit(1);
}

let host = "";
try { host = new URL(target).hostname; } catch {
  console.error("GUILD_IMPORT_URL is not a URL.");
  process.exit(1);
}
if ((host === "clanksmith.com" || host === "www.clanksmith.com") && !allowProd) {
  console.error("Refusing to post to production. Pass --allow-prod if you mean it.");
  process.exit(1);
}

const response = await fetch(target, {
  method: "POST",
  headers: {
    authorization: "Bearer " + token,
    "content-type": "application/json",
    accept: "application/json",
  },
  body: JSON.stringify(body),
});
const text = await response.text();
console.log(String(response.status));
console.log(text);
process.exit(response.ok ? 0 : 1);
