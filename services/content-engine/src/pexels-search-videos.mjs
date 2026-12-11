
import process from "node:process";

const API_URL = "https://api.pexels.com/v1/videos/search";
const API_KEY = process.env.PEXELS_API_KEY;

const query = process.argv.slice(2).join(" ").trim();

function fail(message) {
  console.error(`\nERROR: ${message}`);
  process.exit(1);
}

if (!API_KEY) {
  fail("PEXELS_API_KEY is missing. Check your local .env file.");
}

if (!query) {
  fail('Usage: node --env-file=.env src/pexels-search-videos.mjs "natural skincare routine"');
}

async function searchVideos() {
  const params = new URLSearchParams({
    query,
    orientation: "portrait",
    size: "medium",
    per_page: "8",
    page: "1",
  });

  console.log("\nSOCIAL AI STUDIO — PEXELS VIDEO DISCOVERY");
  console.log("----------------------------------------");
  console.log(`Search: ${query}`);
  console.log("Orientation: Portrait");
  console.log("Minimum size: HD portrait (720px width or higher)");
  console.log("Results requested: 8");
  console.log("\nSearching Pexels...\n");

  const response = await fetch(`${API_URL}?${params}`, {
    headers: {
      Authorization: API_KEY,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(30000),
  });

  if (response.status === 401) {
    fail("Pexels rejected the API key. Check your local .env file.");
  }

  if (response.status === 429) {
    fail("Pexels rate limit reached. Wait before searching again.");
  }

  if (!response.ok) {
    fail(`Pexels returned HTTP ${response.status}.`);
  }

  const data = await response.json();

  console.log(`Total matching results: ${data.total_results}`);
  console.log(`Results returned: ${data.videos.length}`);

  const remaining = response.headers.get("X-Ratelimit-Remaining");
  const limit = response.headers.get("X-Ratelimit-Limit");

  if (remaining !== null && limit !== null) {
    console.log(`Monthly API quota: ${remaining} of ${limit} remaining`);
  }

  if (data.videos.length === 0) {
    console.log("\nNo videos found. Try a different search phrase.");
    return;
  }

  for (const [index, video] of data.videos.entries()) {
    const creator = video.user?.name || "Unknown creator";

    const suitableFiles = (video.video_files || [])
      .filter(
        (file) =>
          file.file_type?.includes("mp4") &&
          file.width >= 720 &&
          file.height > file.width,
      )
      .sort((a, b) => b.height - a.height);

    const bestFile = suitableFiles[0];

    console.log(`\n${index + 1}. VIDEO ID: ${video.id}`);
    console.log(`Creator: ${creator}`);
    console.log(`Resolution: ${video.width} × ${video.height}`);
    console.log(`Duration: ${video.duration} seconds`);
    console.log(`Portrait format: ${video.height > video.width ? "Yes" : "No"}`);
    console.log(
      `Suitable HD portrait file: ${
        bestFile
          ? `${bestFile.width} × ${bestFile.height}`
          : "Not found"
      }`,
    );
    console.log(`Pexels page: ${video.url}`);
    console.log(`Creator profile: ${video.user?.url || "Not available"}`);
    console.log(`Preview image: ${video.image}`);
    console.log(`Direct download: ${bestFile?.link || "Not available"}`);
  }

  console.log("\n----------------------------------------");
  console.log("Discovery completed. No videos were downloaded.");
  console.log("Source: Pexels — https://www.pexels.com/");
}

  searchVideos().catch((error) => {
    console.error("\nUnderlying error:", error.cause || error);

    if (error.name === "TimeoutError") {
      fail("Pexels request timed out. Try again later.");
    }

    fail(error.message);
  });