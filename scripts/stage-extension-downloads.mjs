// Run after build:pwa in a clean checkout. Pass a directory containing the four
// release assets from GitHub. Refuse stale or mixed packages before writing.
import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../dist-pwa/", import.meta.url));
const dir = process.argv[2];
if (!dir) throw Error("Specify the directory with the published release assets");
const release = JSON.parse(await readFile(join(root, "extension-stores.json"), "utf8"));
const files = new Map();
for (const [url, sha256] of [
  [release.chrome.zipUrl, release.chrome.sha256],
  [release.firefox.zipUrl, release.firefox.sha256],
  [release.sourceZipUrl, release.sourceSha256],
  [release.checksumsUrl, release.checksumsSha256],
]) {
  const name = basename(url);
  if (!/^\d+\.\d+\.\d+$/.test(release.version) ||
      url !== `/releases/${release.version}/${name}` ||
      !/^(swig-lping-wallet-(chrome-brave-mv3|firefox-mv3|source)\.zip|SHA256SUMS)$/.test(name))
    throw Error("Invalid release path");
  const bytes = await readFile(join(dir, name));
  if (createHash("sha256").update(bytes).digest("hex") !== sha256)
    throw Error(`Checksum mismatch for ${name}`);
  files.set(url.slice(1), bytes);
  if (name.endsWith(".zip")) files.set(name, bytes);
  if (url === release.chrome.zipUrl) files.set("swig-lping-wallet-mv3.zip", bytes);
}
if (files.size !== 8) throw Error("Incomplete extension release");
await mkdir(join(root, "releases", release.version), { recursive: true });
for (const [name, bytes] of files) {
  try {
    await writeFile(join(root, name), bytes, { flag: "wx" });
  } catch (error) {
    if (error.code !== "EEXIST" || !(await readFile(join(root, name))).equals(bytes)) throw error;
  }
}
console.log(`Verified ${release.version} · ${files.size} download paths`);
