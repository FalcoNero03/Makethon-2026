import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = resolve(rootDir, "public");

rmSync(publicDir, { recursive: true, force: true });
mkdirSync(publicDir, { recursive: true });

for (const rel of ["index.html", "hub-karte.html", "quellen.csv", "ebenen"]) {
  const src = resolve(rootDir, rel);
  if (existsSync(src)) {
    cpSync(src, resolve(publicDir, rel), { recursive: true });
  }
}
