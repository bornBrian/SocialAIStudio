#!/usr/bin/env node
/**
 * Football web miner for the Football Plays channel (zero cost, no API key).
 *
 * Turns one topic into a research pack the scriptwriter can use:
 *   - Wikipedia facts (plain-text summary and sections, free licence);
 *   - Google News RSS headlines with dates (today's news peg);
 *   - Wikimedia Commons images with a clear licence (CC0, public domain,
 *     CC BY, CC BY-SA) and full credit. "No derivatives" and "non-commercial"
 *     images are rejected. Random Google Images results are never used:
 *     they are not licensed for a monetised channel.
 *
 * Output (default `data/football/research/<slug>/`):
 *   research.json   facts, news, image manifest, source links
 *   research.md     readable brief with credits
 *   images/*.jpg    downloaded credit-ready pictures (optional: --no-images)
 *
 * Usage:
 *   node deploy/football-web-mine.mjs --topic "Vinícius Júnior"
 *   node deploy/football-web-mine.mjs --topic "Paris Saint-Germain" --limit 6
 *   node deploy/football-web-mine.mjs --topic "Manchester City" --no-images
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_ROOT = path.join(ROOT, "data", "football", "research");
const UA = "FootballPlaysResearchBot/1.0 (https://github.com/bornBrian/SocialAIStudio; research)";

// Licences we can use on a monetised channel with credit.
const ALLOWED_LICENSE = /\b(cc0|public domain|pd|cc[ -]by[ -]?(?:2\.0|2\.5|3\.0|4\.0)?(?![ -]?(sa|nc|nd))|cc[ -]by[ -]sa[ -]?(?:2\.0|2\.5|3\.0|4\.0)?|cc[ -]by[ -]sa)\b/i;

function parseArgs(argv) {
  const options = { topic: null, out: null, limit: 8, images: true };
  for (let index = 2; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === "--topic") options.topic = argv[++index];
    else if (key === "--out") options.out = argv[++index];
    else if (key === "--limit") options.limit = Number(argv[++index]) || 8;
    else if (key === "--no-images") options.images = false;
    else if (key === "--help" || key === "-h") options.help = true;
  }
  return options;
}

function slugify(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "untitled";
}

function decodeEntities(text) {
  return String(text ?? "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function stripHtml(text) {
  return decodeEntities(String(text ?? "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchText(url, { timeoutMs = 25_000, accept = "*/*" } = {}) {
  const response = await fetch(url, {
    headers: { "User-Agent": UA, Accept: accept, "Accept-Language": "en-US,en;q=0.8" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  return response.text();
}

async function fetchJson(url) {
  const text = await fetchText(url, { accept: "application/json" });
  return JSON.parse(text);
}

/** Wikipedia plain-text extract, canonical URL and lead image file name. */
async function mineWikipedia(topic) {
  const api = new URL("https://en.wikipedia.org/w/api.php");
  api.search = new URLSearchParams({
    action: "query",
    format: "json",
    prop: "extracts|pageimages|info",
    explaintext: "1",
    exsectionformat: "plain",
    piprop: "name|original",
    inprop: "url",
    redirects: "1",
    titles: topic,
  }).toString();
  const data = await fetchJson(api.toString());
  const pages = Object.values(data?.query?.pages ?? {});
  const page = pages.find((item) => item && !item.missing);
  if (!page) return { title: null, summary: "", sections: [], leadImageName: null, url: null };

  const extract = String(page.extract ?? "");
  const paragraphs = extract
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  // Wikipedia plain extract uses short heading lines. Keep the first block as the
  // summary and split the rest into sections when a heading-like line appears.
  const summary = paragraphs.slice(0, 3).join(" ").slice(0, 2600);
  const sections = [];
  let current = { heading: "Background", lines: [] };
  for (const line of paragraphs.slice(3)) {
    const isHeading = line.length <= 60 && !/[.!?,;:]$/.test(line) && /^[A-Z0-9]/.test(line) && line.split(" ").length <= 7;
    if (isHeading && current.lines.length) {
      sections.push(current);
      current = { heading: line, lines: [] };
    } else if (isHeading) {
      current.heading = line;
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.length) sections.push(current);

  return {
    title: page.title ?? null,
    summary,
    sections: sections.map((section) => ({
      heading: section.heading,
      text: section.lines.join(" ").slice(0, 2200),
    })),
    leadImageName: page.pageimage ?? null,
    url: page.fullurl ?? `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title ?? topic)}`,
  };
}

/** Google News RSS: latest headlines that give the story a news peg. */
async function mineNews(topic) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&hl=en-US&gl=US&ceid=US:en`;
  const xml = await fetchText(url, { accept: "application/rss+xml, application/xml, text/xml" });
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((match) => match[1]);
  return items.slice(0, 14).map((item) => {
    const pick = (tag) => {
      const found = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(item);
      return found ? decodeEntities(found[1]).trim() : null;
    };
    const title = pick("title");
    const source = /<source[^>]*url="([^"]+)"[^>]*>([\s\S]*?)<\/source>/i.exec(item);
    return {
      title,
      link: pick("link"),
      published: pick("pubDate") ? new Date(pick("pubDate")).toISOString() : null,
      source: source ? { name: decodeEntities(source[2]).trim(), url: source[1] } : null,
    };
  }).filter((item) => item.title);
}

/** Wikimedia Commons image search with licence filter. */
async function searchCommons(query, limit) {
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  url.search = new URLSearchParams({
    action: "query",
    format: "json",
    generator: "search",
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: "6",
    gsrlimit: String(Math.min(30, Math.max(limit * 4, 12))),
    prop: "imageinfo",
    iiprop: "url|extmetadata|size|mime",
    iiurlwidth: "1600",
  }).toString();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const data = await fetchJson(url.toString());
      if (data?.error) throw new Error(data.error.code ?? "commons error");
      return Object.values(data?.query?.pages ?? {});
    } catch (error) {
      if (attempt === 3) {
        console.warn(`Commons search failed for "${query}": ${error.message}`);
        return [];
      }
      await sleep(1200 * (attempt + 1));
    }
  }
  return [];
}

function commonsLicense(page) {
  const meta = page.imageinfo?.[0]?.extmetadata ?? {};
  const short = stripHtml(meta.LicenseShortName?.value ?? "");
  const licenseUrl = String(meta.LicenseUrl?.value ?? "");
  const artist = stripHtml(meta.Artist?.value ?? "").slice(0, 120);
  const credit = stripHtml(meta.Credit?.value ?? "").slice(0, 120);
  return { short, licenseUrl, artist, credit };
}

async function mineImages(topic, limit, outDir, download) {
  const pages = await searchCommons(topic, limit);
  const kept = [];
  let index = 0;
  for (const page of pages) {
    if (kept.length >= limit) break;
    const info = page.imageinfo?.[0];
    if (!info) continue;
    const mime = String(info.mime ?? "");
    if (!/^image\/(jpeg|png|webp)$/.test(mime)) continue;
    if (Number(info.width ?? 0) < 1000) continue;
    const { short, licenseUrl, artist, credit } = commonsLicense(page);
    if (!short || !ALLOWED_LICENSE.test(short)) continue;
    const pageUrl = `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(String(page.title ?? "").replace(/^File:/i, ""))}`;
    const imageUrl = String(info.thumburl ?? info.url ?? "");
    if (!imageUrl) continue;
    index += 1;
    const ext = mime === "image/png" ? "png" : "jpg";
    const name = `${String(index).padStart(2, "0")}-${slugify(short)}-${slugify(String(page.title ?? "image").replace(/^File:/i, "").replace(/\.[a-z0-9]+$/i, ""))}.${ext}`.slice(0, 120);
    let file = null;
    if (download) {
      try {
        const response = await fetch(imageUrl, {
          headers: { "User-Agent": UA },
          signal: AbortSignal.timeout(40_000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length < 2000) throw new Error("file too small");
        await writeFile(path.join(outDir, "images", name), buffer);
        file = `images/${name}`;
        await sleep(350);
      } catch (error) {
        console.warn(`Image download failed (${name}): ${error.message}`);
      }
    }
    kept.push({
      title: stripHtml(String(page.title ?? "").replace(/^File:/i, "")),
      file,
      sourcePage: pageUrl,
      imageUrl,
      width: info.width ?? null,
      height: info.height ?? null,
      license: short,
      licenseUrl: licenseUrl || null,
      artist: artist || null,
      credit: credit || null,
      creditLine: `${stripHtml(String(page.title ?? "").replace(/^File:/i, ""))} by ${artist || credit || "Wikimedia Commons contributor"} (${short})`,
    });
  }
  return kept;
}

function markdownBrief(pack) {
  const lines = [];
  lines.push(`# Research pack: ${pack.topic}`);
  lines.push("");
  lines.push(`Mined: ${pack.minedAt}`);
  lines.push("");
  if (pack.wikipedia?.summary) {
    lines.push("## What happened (Wikipedia)");
    lines.push("");
    lines.push(pack.wikipedia.summary);
    lines.push("");
    lines.push(`Source: ${pack.wikipedia.url}`);
    lines.push("");
  }
  if (pack.wikipedia?.sections?.length) {
    lines.push("## Background sections");
    lines.push("");
    for (const section of pack.wikipedia.sections) {
      lines.push(`### ${section.heading}`);
      lines.push("");
      lines.push(section.text);
      lines.push("");
    }
  }
  if (pack.news?.length) {
    lines.push("## Today's news peg (Google News RSS headlines)");
    lines.push("");
    for (const item of pack.news) {
      const date = item.published ? item.published.slice(0, 10) : "date unknown";
      lines.push(`- ${date} - ${item.title}${item.source?.name ? ` (${item.source.name})` : ""}`);
    }
    lines.push("");
    lines.push("Headlines are leads only. Check the facts in the Wikipedia section before you write.");
    lines.push("");
  }
  if (pack.images?.length) {
    lines.push("## Credit-ready images (Wikimedia Commons)");
    lines.push("");
    lines.push("| File | Credit | Licence | Source |");
    lines.push("| --- | --- | --- | --- |");
    for (const image of pack.images) {
      lines.push(`| ${image.file ?? "(not downloaded)"} | ${image.creditLine.replaceAll("|", "/")} | ${image.license} | ${image.sourcePage} |`);
    }
    lines.push("");
    lines.push("Put every credit line you use in the video description. Keep the source list.");
  } else {
    lines.push("## Images");
    lines.push("");
    lines.push("No licensed images found for this topic. Use original drawn graphics or another topic.");
  }
  lines.push("");
  return lines.join("\n");
}

async function main() {
  const options = parseArgs(process.argv);
  if (!options.topic) {
    console.error("Usage: node deploy/football-web-mine.mjs --topic \"<story or player>\" [--limit 8] [--no-images] [--out <dir>]");
    process.exitCode = 1;
    return;
  }
  const slug = slugify(options.topic);
  const outDir = options.out ? path.resolve(ROOT, options.out) : path.join(OUT_ROOT, slug);
  await mkdir(path.join(outDir, "images"), { recursive: true });

  console.log(`Mining topic "${options.topic}" ...`);
  const [wikipedia, news, images] = await Promise.all([
    mineWikipedia(options.topic).catch((error) => {
      console.warn(`Wikipedia failed: ${error.message}`);
      return { title: null, summary: "", sections: [], leadImageName: null, url: null };
    }),
    mineNews(options.topic).catch((error) => {
      console.warn(`News failed: ${error.message}`);
      return [];
    }),
    mineImages(options.topic, options.limit, outDir, options.images).catch((error) => {
      console.warn(`Commons failed: ${error.message}`);
      return [];
    }),
  ]);

  const pack = {
    schemaVersion: 1,
    kind: "football-research-pack",
    topic: options.topic,
    slug,
    minedAt: new Date().toISOString(),
    wikipedia,
    news,
    images,
    sources: [
      ...(wikipedia.url ? [{ type: "encyclopedia", title: wikipedia.title, url: wikipedia.url, license: "CC BY-SA 4.0 (Wikipedia text)" }] : []),
      ...news.map((item) => ({ type: "headline", title: item.title, url: item.link, source: item.source?.name ?? null })),
      ...images.map((image) => ({ type: "image", title: image.title, url: image.sourcePage, license: image.license, credit: image.creditLine })),
    ],
  };

  await writeFile(path.join(outDir, "research.json"), `${JSON.stringify(pack, null, 2)}\n`, "utf8");
  await writeFile(path.join(outDir, "research.md"), markdownBrief(pack), "utf8");

  console.log(`Saved ${path.relative(ROOT, outDir).replaceAll("\\", "/")}/research.json`);
  console.log(`  Wikipedia: ${wikipedia.summary ? `${wikipedia.summary.split(/\s+/).length} words in summary, ${wikipedia.sections.length} sections` : "none"}`);
  console.log(`  News headlines: ${news.length}`);
  console.log(`  Licensed images: ${images.length}${options.images ? ` (downloaded ${images.filter((i) => i.file).length})` : " (not downloaded)"}`);
}

main().catch((error) => {
  console.error(String(error?.stack ?? error));
  process.exitCode = 1;
});
