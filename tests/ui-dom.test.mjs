import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const extRoot = resolve(__dirname, "../extension");

function extractHtmlIds(html) {
  const ids = new Set();
  for (const match of html.matchAll(/\bid=["']([^"']+)["']/g)) {
    ids.add(match[1]);
  }
  return ids;
}

function extractJsIdLookups(js) {
  const ids = new Set();
  for (const match of js.matchAll(/\$\(["']([^"']+)["']\)/g)) {
    ids.add(match[1]);
  }
  return ids;
}

function extractLocalRefs(html) {
  const refs = [];
  for (const match of html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)) {
    const val = match[1];
    if (!val.startsWith("http://") && !val.startsWith("https://") && val !== "#") {
      refs.push(val);
    }
  }
  return refs;
}

test("popup.html contains every DOM id referenced by popup.js and valid local assets", () => {
  const htmlPath = resolve(extRoot, "src/popup/popup.html");
  const jsPath = resolve(extRoot, "src/popup/popup.js");
  const html = readFileSync(htmlPath, "utf8");
  const js = readFileSync(jsPath, "utf8");

  const htmlIds = extractHtmlIds(html);
  const jsIds = extractJsIdLookups(js);

  assert.ok(jsIds.size > 15, "Expected popup.js to reference DOM element IDs");
  for (const id of jsIds) {
    assert.ok(htmlIds.has(id), `Missing id="${id}" in popup.html`);
  }

  for (const ref of extractLocalRefs(html)) {
    const target = resolve(dirname(htmlPath), ref);
    assert.ok(existsSync(target), `Missing local reference "${ref}" in popup.html`);
  }
});

test("options.html contains every DOM id referenced by options.js and valid local assets", () => {
  const htmlPath = resolve(extRoot, "src/options/options.html");
  const jsPath = resolve(extRoot, "src/options/options.js");
  const html = readFileSync(htmlPath, "utf8");
  const js = readFileSync(jsPath, "utf8");

  const htmlIds = extractHtmlIds(html);
  const jsIds = extractJsIdLookups(js);

  assert.ok(jsIds.size > 10, "Expected options.js to reference DOM element IDs");
  for (const id of jsIds) {
    assert.ok(htmlIds.has(id), `Missing id="${id}" in options.html`);
  }

  for (const ref of extractLocalRefs(html)) {
    const target = resolve(dirname(htmlPath), ref);
    assert.ok(existsSync(target), `Missing local reference "${ref}" in options.html`);
  }
});

test("manifest.json satisfies Edge Add-ons and Chrome Web Store field length limits", () => {
  const manifest = JSON.parse(readFileSync(resolve(extRoot, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.name.length <= 45, `name too long: ${manifest.name.length}`);
  assert.ok(
    manifest.short_name.length <= 12,
    `short_name too long: ${manifest.short_name.length}`
  );
  assert.ok(
    manifest.description.length <= 132,
    `description too long: ${manifest.description.length}`
  );
  for (const iconPath of Object.values(manifest.icons)) {
    assert.ok(existsSync(resolve(extRoot, iconPath)), `Missing icon: ${iconPath}`);
  }
});
