import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readUrlText, writeUrlText, type UrlValue } from "@telorun/sdk";
import { parseSitemap, type SitemapItem } from "../src/sitemap-reader.js";

const url = (text: string): UrlValue => {
  const read = readUrlText(text);
  if (!("value" in read)) throw new Error(read.refusal);
  return read.value;
};
const bytes = (text: string) => new TextEncoder().encode(text);
const NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"';

async function collect(entries: AsyncIterable<SitemapItem>): Promise<SitemapItem[]> {
  const out: SitemapItem[] = [];
  for await (const entry of entries) out.push(entry);
  return out;
}

async function* chunked(data: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < data.length; at += size) yield data.subarray(at, at + size);
}

const location = url("https://acme.example/shop/sitemap.xml");
const urlset = (body: string) => `<?xml version="1.0"?><urlset ${NS} xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">${body}</urlset>`;

describe("parseSitemap", () => {
  it("reads a urlset, ignoring extension namespaces, and decides scope", async () => {
    const parsed = await parseSitemap(
      bytes(
        urlset(
          `<url><loc>https://acme.example/shop/a</loc><lastmod>2026-01-05</lastmod><changefreq>daily</changefreq><priority>0.8</priority><image:image><image:loc>https://cdn/x.png</image:loc></image:image></url>
           <url><loc>/other/b</loc></url>
           <url><loc>http://acme.example/shop/c</loc></url>`,
        ),
      ),
      location,
    );
    expect(parsed.type).toBe("urlset");
    const items = (await collect(parsed.entries)) as Array<Record<string, unknown>>;
    expect(items.map((i) => [writeUrlText(i.loc), i.inScope, i.changefreq, i.priority])).toEqual([
      ["https://acme.example/shop/a", true, "daily", 0.8],
      ["https://acme.example/other/b", false, null, null],
      ["http://acme.example/shop/c", false, null, null],
    ]);
    expect(items[1]!.lastmod).toBeNull();
  });

  it("reads an index and a plain-text sitemap", async () => {
    const index = await parseSitemap(bytes(`<sitemapindex ${NS}><sitemap><loc>/shop/p1.xml</loc><lastmod>2026-02-01</lastmod></sitemap></sitemapindex>`), location);
    expect(index.type).toBe("sitemapindex");
    expect((await collect(index.entries)).map((i) => (i as { loc: UrlValue }).loc.path)).toEqual(["/shop/p1.xml"]);

    const text = await parseSitemap(bytes("﻿https://acme.example/shop/a\r\n\r\n/shop/b\nService temporarily unavailable\nhttp://[bad\n"), location);
    expect(text.type).toBe("text");
    const items = await collect(text.entries);
    expect(items.map((i) => ("loc" in i ? writeUrlText(i.loc) : i.text))).toEqual(["https://acme.example/shop/a", "/shop/b", "Service temporarily unavailable", "http://[bad"]);
    expect(items.map((i) => "error" in i)).toEqual([false, true, true, true]);
  });

  it("inflates by magic bytes, from bytes and from a stream", async () => {
    const data = gzipSync(bytes(urlset("<url><loc>/shop/a</loc></url><url><loc>/shop/b</loc></url>")));
    for (const content of [new Uint8Array(data), chunked(new Uint8Array(data), 7)]) {
      const parsed = await parseSitemap(content, location);
      expect(parsed.type).toBe("urlset");
      expect(await collect(parsed.entries)).toHaveLength(2);
    }
  });

  it("reports a malformed entry and keeps reading", async () => {
    const parsed = await parseSitemap(
      bytes(urlset("<url><loc>/shop/a</loc></url><url><loc>http://[bad</loc></url><url><loc>/shop/b</loc><lastmod>soon</lastmod></url><url><changefreq>daily</changefreq></url><url><loc>/shop/z</loc></url>")),
      location,
    );
    const items = await collect(parsed.entries);
    expect(items.map((i) => ("error" in i ? i.error.code : "ok"))).toEqual(["ok", "ERR_XML_FIELD_CONVERSION", "ERR_XML_FIELD_CONVERSION", "ERR_XML_FIELD_MISSING", "ok"]);
    expect((items[1] as { text: string }).text).toContain("<loc>");
  });

  it("refuses more than the entry limit", async () => {
    const parsed = await parseSitemap(bytes(urlset("<url><loc>/shop/a</loc></url>".repeat(3))), location, { maxEntries: 2, maxBytes: 1 << 20 });
    await expect(collect(parsed.entries)).rejects.toMatchObject({ code: "ERR_SITEMAP_LIMIT_EXCEEDED" });
    const text = await parseSitemap(bytes("https://acme.example/a\nhttps://acme.example/b\nhttps://acme.example/c\n"), location, { maxEntries: 2, maxBytes: 1 << 20 });
    await expect(collect(text.entries)).rejects.toMatchObject({ code: "ERR_SITEMAP_LIMIT_EXCEEDED" });
  });

  it("refuses more than the byte limit uncompressed, however it is compressed", async () => {
    const big = bytes(urlset("<url><loc>/shop/a</loc></url>".repeat(200)));
    const gz = new Uint8Array(gzipSync(big));
    expect(gz.length).toBeLessThan(200);
    await expect(parseSitemap(gz, location, { maxEntries: 1000, maxBytes: 1000 }).then((p) => collect(p.entries))).rejects.toMatchObject({ code: "ERR_SITEMAP_LIMIT_EXCEEDED" });
  });

  it("refuses what is not a sitemap, with the cause kept for xml faults", async () => {
    await expect(parseSitemap(bytes("<html><body/></html>"), location)).rejects.toMatchObject({ code: "ERR_SITEMAP_MALFORMED" });
    const cut = await parseSitemap(bytes(urlset("<url><loc>/shop/a</loc>")), location);
    await expect(collect(cut.entries)).rejects.toMatchObject({ code: "ERR_SITEMAP_MALFORMED", cause: { code: "ERR_XML_MALFORMED" } });
    const entity = await parseSitemap(bytes(`<!DOCTYPE urlset [<!ENTITY x "y">]><urlset ${NS}><url><loc>&x;</loc></url></urlset>`), location);
    await expect(collect(entity.entries)).rejects.toMatchObject({ code: "ERR_SITEMAP_MALFORMED", cause: { code: "ERR_XML_ENTITY_REFUSED" } });
    await expect(parseSitemap(new Uint8Array(gzipSync(bytes("x"))).subarray(0, 12), location).then((p) => collect(p.entries))).rejects.toMatchObject({ code: "ERR_SITEMAP_MALFORMED" });
  });
});
