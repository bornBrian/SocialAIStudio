
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "../../..");

const packageName = process.argv[2];
const language = process.argv[3] || "en";
const country = process.argv[4] || "US";

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

if (!packageName) {
  fail(
    "Usage: npm run assets:discover -- <package-name> [language] [country]",
  );
}

if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName)) {
  fail("Invalid Android package name.");
}

function attributes(tag) {
  const result = {};
  const pattern =
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;

  for (const match of tag.matchAll(pattern)) {
    result[match[1].toLowerCase()] =
      match[2] ?? match[3] ?? match[4] ?? "";
  }

  return result;
}

function decodeHtml(value) {
  return (
    value
      ?.replaceAll("&amp;", "&")
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">") ?? null
  );
}

function getMeta(html, key, value) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];

  for (const tag of tags) {
    const attrs = attributes(tag);

    if (attrs[key.toLowerCase()]?.toLowerCase() === value.toLowerCase()) {
      return decodeHtml(attrs.content || null);
    }
  }

  return null;
}

function getCanonical(html) {
  const tags = html.match(/<link\b[^>]*>/gi) || [];

  for (const tag of tags) {
    const attrs = attributes(tag);

    if (attrs.rel?.toLowerCase().split(/\s+/).includes("canonical")) {
      return decodeHtml(attrs.href || null);
    }
  }

  return null;
}

async function downloadImage(imageUrl) {
  const url = new URL(imageUrl);

  if (
    url.protocol !== "https:" ||
    url.hostname !== "play-lh.googleusercontent.com"
  ) {
    fail("Image URL is not from the approved Google Play image host.");
  }

  const response = await fetch(url, {
    signal: AbortSignal.timeout(20000),
  });

  if (!response.ok) {
    fail(`Image download failed: HTTP ${response.status}`);
  }

  const contentType = response.headers.get("content-type") || "";

  const extensions = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
  };

  const extension = extensions[contentType.split(";")[0].trim()];

  if (!extension) {
    fail(`Unsupported image format: ${contentType}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());

  if (buffer.length === 0 || buffer.length > 5 * 1024 * 1024) {
    fail("Image is empty or exceeds the 5 MB download limit.");
  }

  const directory = path.join(
    projectRoot,
    "assets",
    "images",
    "apps",
    packageName,
  );

  await mkdir(directory, { recursive: true });

  const destination = path.join(directory, `listing-image-candidate${extension}`);

  await writeFile(destination, buffer);

  console.log(`Downloaded candidate: ${destination}`);
  console.log(`File size: ${buffer.length} bytes`);
  console.log(`Image format: ${contentType}`);
}

async function discover() {
  const url = new URL("https://play.google.com/store/apps/details");

  url.searchParams.set("id", packageName);
  url.searchParams.set("hl", language);
  url.searchParams.set("gl", country);

  console.log("\nSOCIAL AI STUDIO — APP ASSET DISCOVERY");
  console.log("--------------------------------------");
  console.log(`Package: ${packageName}`);
  console.log(`Language: ${language}`);
  console.log(`Country: ${country}`);
  console.log("\nChecking public Google Play listing...\n");

  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; SocialAIStudio/1.0)",
      Accept: "text/html",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(20000),
  });

  console.log(`HTTP status: ${response.status}`);

  if (!response.ok) {
    fail(`Google Play returned HTTP ${response.status}.`);
  }

  const html = await response.text();

  const canonical = getCanonical(html);
  const responseUrl = new URL(response.url);

  let canonicalPackage = null;

  if (canonical) {
    try {
      canonicalPackage = new URL(canonical).searchParams.get("id");
    } catch {
      canonicalPackage = null;
    }
  }

  const responsePackage = responseUrl.searchParams.get("id");

  const identityVerified =
    canonicalPackage === packageName ||
    (!canonicalPackage && responsePackage === packageName);

  const title = getMeta(html, "property", "og:title");
  const description = getMeta(html, "property", "og:description");
  const image = getMeta(html, "property", "og:image");

  console.log(`Canonical URL: ${canonical || "Not found"}`);
  console.log(`App title: ${title || "Not found"}`);
  console.log(`Description: ${description || "Not found"}`);
  console.log(`Package identity: ${identityVerified ? "VERIFIED" : "NOT VERIFIED"}`);
  console.log(`Listing image candidate: ${image ? "Found" : "Not found"}`);

  if (!identityVerified) {
    fail("Could not verify the requested package. No image was downloaded.");
  }

  if (image) {
    console.log(`Image URL: ${image}`);
    await downloadImage(image);
    console.log(
      "\nIMPORTANT: This is a listing-image candidate, not a confirmed app icon.",
    );
    console.log("Verify the image before using it in a campaign.");
  } else {
    console.log("No listing image was found.");
  }

  console.log("\nDiscovery completed.");
}

discover().catch((error) => {
  console.error(`Discovery failed: ${error.message}`);
  process.exitCode = 1;
});
