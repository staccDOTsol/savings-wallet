import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../worker/index.ts";

const origin = "https://wallet.lping.fun";
const shell = "<!doctype html><body>Wallet</body>";
const env = {
  ASSETS: {
    async fetch(req: Request) {
      const path = new URL(req.url).pathname;
      if (path === "/index.html" || path === "/") {
        return new Response(shell, { headers: { "content-type": "text/html" } });
      }
      if (path === "/assets/client.js") {
        return new Response("ok", { headers: { "cache-control": "max-age=30", "content-type": "application/javascript" } });
      }
      return new Response("", { status: 404 });
    },
  },
};
const request = (path: string, method = "GET") => worker.fetch(new Request(origin + path, { method }), env);

test("wallet HTML opts out of automatic edge injection, including client routes and both policy URLs", async () => {
  for (const method of ["GET", "HEAD"]) {
    for (const path of ["/", "/index.html", "/wallet", "/privacy", "/privacy/"]) {
      const result = await request(path, method);
      const policy = path.startsWith("/privacy");
      assert.equal(result.status, 200);
      assert.match(result.headers.get("content-type")!, /^text\/html/);
      assert.equal(result.headers.get("cache-control"), policy ? "public, max-age=300, no-transform" : "no-cache, no-transform");
      assert.equal(result.headers.get("x-frame-options"), "DENY");
      if (!policy) assert.match(result.headers.get("link")!, /api-catalog/);
      if (method === "HEAD") continue;
      const body = await result.text();
      assert.doesNotMatch(body, /cloudflareinsights\.com|data-cf-beacon/);
      if (policy) {
        assert.match(body, /No analytics beacons/);
        assert.match(body, /Google Fonts/);
        assert.doesNotMatch(body, /no IP logs/i);
      } else assert.equal(body, shell);
    }
  }
});

test("non-HTML cache policy and API routing stay independent of the wallet shell", async () => {
  const js = await request("/assets/client.js");
  assert.equal(js.headers.get("cache-control"), "max-age=30");
  assert.equal(await js.text(), "ok");
  const missing = await request("/api/unknown");
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get("content-type")!, /^application\/json/);
  assert.equal((await request("/robots.txt")).headers.get("cache-control"), "public, max-age=300");
});

test("returning visitors keep cached documents, scripts, registries and downloads on revalidation", async () => {
  const headers = { "If-None-Match": '"current"' };
  const assets = {
    async fetch(request: Request) {
      assert.equal(request.headers.get("if-none-match"), '"current"');
      const path = new URL(request.url).pathname;
      if (path === "/wallet" || path === "/assets/missing.js") return new Response(null, { status: 404 });
      return new Response(null, { status: 304, headers: { ETag: '"current"' } });
    },
  };
  const visit = (path: string) => worker.fetch(new Request(origin + path, { headers }), { ASSETS: assets });
  for (const path of ["/", "/index.html", "/wallet", "/assets/app.js", "/assets/style.css",
    "/favicon.svg", "/swig-pwa-kit.js", "/manifest.webmanifest", "/api/xnfts", "/api/xnfts/onchain",
    "/api/ouija-directory", "/xnfts/registry.json", "/extension-stores.json",
    "/swig-lping-wallet-mv3.zip", "/releases/1.0.26/SHA256SUMS"]) {
    const res = await visit(path);
    assert.equal(res.status, 304, path);
    assert.equal(res.headers.get("etag"), '"current"');
    assert.equal(res.body, null);
    if (["/", "/index.html", "/wallet"].includes(path)) {
      assert.equal(res.headers.get("cache-control"), "no-cache, no-transform");
      assert.match(res.headers.get("link")!, /api-catalog/);
    }
  }
  assert.equal((await visit("/assets/missing.js")).status, 404);
});
