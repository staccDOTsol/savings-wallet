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
