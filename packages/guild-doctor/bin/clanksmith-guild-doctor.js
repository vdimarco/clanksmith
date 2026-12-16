#!/usr/bin/env node
import { existsSync } from "node:fs";

const dist = new URL("../dist/cli.js", import.meta.url);
const src = new URL("../src/cli.ts", import.meta.url);
try {
  const { main } = await import(existsSync(dist) ? dist.href : src.href);
  process.exitCode = await main(process.argv.slice(2));
} catch {
  console.error("Guild Doctor could not complete the check. Check the installation and try again.");
  process.exitCode = 1;
}
