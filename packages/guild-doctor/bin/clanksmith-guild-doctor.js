#!/usr/bin/env node
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, "..", "dist", "cli.js");
const src = join(root, "..", "src", "cli.ts");
const target = existsSync(dist) ? dist : src;
const mod = await import(pathToFileURL(target).href);
const code = await mod.main(process.argv.slice(2));
process.exit(code);
