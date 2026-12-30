#!/usr/bin/env node
/**
 * Drift Into Nature — cloud live streamer (YouTube Live + FFmpeg RTMP).
 *
 * This tool runs on a cloud machine (GitHub Actions runner or a free VM), not
 * on your PC. It creates a YouTube live broadcast, points it at a reusable
 * stream key, and loops one or more already-rendered 4K films to YouTube for
 * the requested number of hours. At the end it stops FFmpeg and completes the
 * broadcast. The stream key is never printed or written to disk.
 *
 * Safety gate: nothing goes live unless BOTH --live is passed and
 * NATURE_LIVE=true. Without both, the tool prints the plan (dry run).
 *
 * Credentials: NATURE_YOUTUBE_CLIENT_ID / _CLIENT_SECRET / _REFRESH_TOKEN
 * (from .env.nature locally, or from repository secrets in GitHub Actions).
 *
 * Usage:
 *   node deploy/nature-live-stream.mjs --check
 *   node deploy/nature-live-stream.mjs --dry-run --playlist live-films.txt --hours 5.5
 *   NATURE_LIVE=true node deploy/nature-live-stream.mjs --live --playlist live-films.txt --hours 5.5 \
 *       --title "4K Nature Live • Calm Waterfalls, Forests & Ocean | Drift Into Nature"
 */
import { spawn } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { refreshYouTubeAccessToken } from "../services/publisher/src/live.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIVE_STATE_FILE = path.join(ROOT, "data", "nature", "live-state.json");
const REPORT_DIR = path.join(ROOT, "exports", "live");
const LIVE_API = "https://www.googleapis.com/youtube/v3";
const RUNTIME_API = "https://www.googleapis.com/youtube/v3/liveBroadcasts";
const DEFAULT_TITLE = "4K Nature Live | Calm Waterfalls, Forests & Ocean — Relaxing Scenery";
const LIVE_HELP_URL = "https://www.youtube.com/features";

function parseArgs(argv) {
  const options = {
    check: false,
    live: false,
    chain: false,
    hours: 6,
    title: DEFAULT_TITLE,
    description: "",
    privacy: "public",
    film: [],
    playlist: null,
    categoryId: "15",
    pollSeconds: 30,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--check") options.check = true;
    else if (key === "--live") options.live = true;
    else if (key === "--dry-run") options.live = false;
    else if (key === "--chain") options.chain = true;
    else if (key === "--hours") options.hours = Number(argv[++i]) || 6;
    else if (key === "--title") options.title = String(argv[++i] ?? "").slice(0, 100);
    else if (key === "--description") options.description = String(argv[++i] ?? "");
    else if (key === "--privacy") options.privacy = String(argv[++i] ?? "public");
    else if (key === "--film") options.film.push(path.resolve(argv[++i]));
    else if (key === "--playlist") options.playlist = path.resolve(argv[++i]);
    else if (key === "--category") options.categoryId = String(argv[++i] ?? "15");
    else if (key === "--poll") options.pollSeconds = Math.max(5, Number(argv[++i]) || 30);
  }
  return options;
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function loadEnvFile(file) {
  let text = "";
  try {
    text = await readFile(file, "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[match[1]] = value;
  }
}

function readCreds() {
  const env = process.env;
  const pick = (name) => String(env[`NATURE_YOUTUBE_${name}`] ?? env[`YOUTUBE_${name}`] ?? "").trim();
  const creds = { clientId: pick("CLIENT_ID"), clientSecret: pick("CLIENT_SECRET"), refreshToken: pick("REFRESH_TOKEN") };
  if (!creds.clientId || !creds.clientSecret || !creds.refreshToken) {
    throw new Error("Missing NATURE_YOUTUBE_CLIENT_ID / _CLIENT_SECRET / _REFRESH_TOKEN (or YOUTUBE_* equivalents).");
  }
  return creds;
}

async function getToken(creds) {
  const refreshed = await refreshYouTubeAccessToken(creds);
  return { accessToken: refreshed.accessToken, obtainedAt: Date.now(), expiresIn: refreshed.expiresIn ?? 3600 };
}

async function api(token, method, url, body = null) {
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return { ok: response.ok, status: response.status, payload, error: payload?.error ?? null };
}

function errorText(result) {
  const error = result.error;
  if (!error) return `HTTP ${result.status}`;
  const reason = error.errors?.[0]?.reason ? ` (${error.errors[0].reason})` : "";
  return `${error.code ?? result.status} ${error.message ?? "YouTube API error"}${reason}`;
}

function explainLiveError(result) {
  const text = `${result?.error?.message ?? ""} ${result?.error?.errors?.[0]?.reason ?? ""}`.toLowerCase();
  if (result?.status === 403 && (text.includes("not enabled for live streaming") || text.includes("live_streaming_not_enabled") || text.includes("livestreamingnotenabled"))) {
    return `The channel is not enabled for live streaming yet. Open ${LIVE_HELP_URL}, verify the account, turn on live streaming, then wait about 24 hours.`;
  }
  if (result?.status === 403 && text.includes("insufficient")) {
    return "The refresh token does not have the YouTube live scope (youtube.force-ssl). Run the OAuth consent again with that scope.";
  }
  return null;
}

async function checkLive(creds) {
  const token = await getToken(creds);
  const channel = await api(token.accessToken, "GET", `${LIVE_API}/channels?part=id,snippet&mine=true`);
  const item = channel.payload?.items?.[0] ?? null;
  const broadcasts = await api(token.accessToken, "GET", `${RUNTIME_API}?part=id,status&mine=true&broadcastType=all&maxResults=5`);
  if (!broadcasts.ok) {
    return {
      liveEnabled: false,
      channel: item?.snippet?.title ?? null,
      reason: explainLiveError(broadcasts) ?? errorText(broadcasts),
    };
  }
  const streams = await api(token.accessToken, "GET", `${LIVE_API}/liveStreams?part=id,snippet,cdn,status&mine=true&maxResults=5`);
  if (!streams.ok) {
    return {
      liveEnabled: false,
      channel: item?.snippet?.title ?? null,
      reason: explainLiveError(streams) ?? errorText(streams),
    };
  }
  return {
    liveEnabled: true,
    channel: item?.snippet?.title ?? null,
    broadcasts: (broadcasts.payload?.items ?? []).map((b) => ({
      id: b.id,
      title: b.snippet?.title ?? null,
      lifeCycleStatus: b.status?.lifeCycleStatus ?? null,
    })),
    reusableStreams: (streams.payload?.items ?? []).length,
  };
}

async function readLiveState() {
  try {
    return JSON.parse(await readFile(LIVE_STATE_FILE, "utf8"));
  } catch {
    return { schemaVersion: 1, reusableStreamId: null };
  }
}

async function writeLiveState(state) {
  await mkdir(path.dirname(LIVE_STATE_FILE), { recursive: true });
  await writeFile(LIVE_STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

/** The 24h window starts at 16:00 UTC (19:00 EAT) and ends 24 hours later. */
function chainWindow(now = Date.now()) {
  const start = new Date(now);
  start.setUTCHours(16, 0, 0, 0);
  if (start.getTime() > now) start.setUTCDate(start.getUTCDate() - 1);
  return { start, end: new Date(start.getTime() + 24 * 3600_000) };
}

async function ensureReusableStream(token, title) {
  const state = await readLiveState();
  if (state.reusableStreamId) {
    const found = await api(token, "GET", `${LIVE_API}/liveStreams?part=id,status,cdn&id=${encodeURIComponent(state.reusableStreamId)}`);
    if (found.ok && found.payload?.items?.[0]?.id) return { id: state.reusableStreamId, created: false };
  }
  const body = {
    snippet: { title: "Drift Into Nature — 4K cloud stream" },
    cdn: { frameRate: "30fps", resolution: "2160p", ingestionType: "rtmp" },
    contentDetails: { isReusable: true },
  };
  let inserted = await api(token, "POST", `${LIVE_API}/liveStreams?part=snippet,cdn,status,contentDetails`, body);
  if (!inserted.ok && inserted.error?.errors?.[0]?.reason === "unexpectedPart") {
    // Some API revisions reject contentDetails on liveStreams; fall back.
    inserted = await api(token, "POST", `${LIVE_API}/liveStreams?part=snippet,cdn,status`, {
      snippet: body.snippet,
      cdn: body.cdn,
    });
  }
  if (!inserted.ok || !inserted.payload?.id) {
    throw new Error(explainLiveError(inserted) ?? `Could not create a YouTube live stream: ${errorText(inserted)}`);
  }
  const id = inserted.payload.id;
  await mkdir(path.dirname(LIVE_STATE_FILE), { recursive: true });
  await writeFile(LIVE_STATE_FILE, `${JSON.stringify({ ...state, reusableStreamId: id, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
  return { id, created: true };
}

function broadcastBody({ title, description, privacy, categoryId, autoStop = true }) {
  return {
    snippet: {
      title: title.slice(0, 100),
      description: description.slice(0, 4900),
      scheduledStartTime: new Date(Date.now() + 10_000).toISOString(),
      categoryId,
    },
    status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
    contentDetails: {
      enableAutoStart: true,
      // Chain mode keeps the broadcast live while the next cloud block starts.
      enableAutoStop: autoStop,
      // YouTube no longer lets most channels turn off DVR/recording (403
      // disableRecordingNotAllowed). Keep both on so the broadcast is created.
      enableDvr: true,
      recordFromStart: true,
      startWithSlate: false,
      latencyPreference: "normal",
    },
  };
}

async function resolveFilms(options) {
  const films = [...options.film];
  if (options.playlist) {
    const text = await readFile(options.playlist, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      films.push(path.isAbsolute(trimmed) ? trimmed : path.resolve(ROOT, trimmed));
    }
  }
  const checked = [];
  for (const film of films) {
    if (!(await exists(film))) throw new Error(`Film file not found: ${film}`);
    const info = await stat(film);
    if (info.size < 1_000_000) throw new Error(`Film file looks empty: ${film}`);
    checked.push({ file: film, bytes: info.size });
  }
  if (!checked.length) throw new Error("No film given. Pass --film <mp4> or --playlist <txt>.");
  return checked;
}

function concatList(films, listFile) {
  const lines = films.map(({ file }) => `file '${path.resolve(file).replace(/\\/g, "/").replace(/'/g, "'\\''")}'`);
  return writeFile(listFile, `${lines.join("\n")}\n`, "utf8");
}

function startFfmpeg({ listFile, rtmpUrl, streamKey }) {
  const target = `${rtmpUrl.replace(/\/+$/, "")}/${streamKey}`;
  // Concat + infinite loop: the playlist plays round and round for the whole window.
  const args = [
    "-hide_banner", "-loglevel", "warning",
    "-re", "-f", "concat", "-safe", "0", "-stream_loop", "-1", "-i", listFile,
    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
    "-flvflags", "no_duration_filesize", "-f", "flv", target,
  ];
  const child = spawn("ffmpeg", args, { cwd: ROOT, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const redact = (text) => String(text ?? "").split(streamKey).join("[stream-key]");
  const log = [];
  const collect = (chunk) => {
    for (const line of redact(chunk.toString()).split(/\r?\n/)) {
      if (line.trim()) log.push(line.slice(0, 300));
    }
    while (log.length > 30) log.shift();
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  const exit = new Promise((resolve) => {
    child.on("error", (error) => resolve({ code: 1, error: error.message }));
    child.on("close", (code) => resolve({ code: code ?? 0 }));
  });
  return { child, exit, log: () => log.slice(-8), redact };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollBroadcast(tokenHolder, creds, broadcastId) {
  if (Date.now() - tokenHolder.obtainedAt > (tokenHolder.expiresIn - 300) * 1000) {
    Object.assign(tokenHolder, await getToken(creds));
  }
  const result = await api(tokenHolder.accessToken, "GET", `${RUNTIME_API}?part=status,snippet&id=${encodeURIComponent(broadcastId)}`);
  if (!result.ok) return { ok: false, status: null, error: errorText(result) };
  const item = result.payload?.items?.[0] ?? null;
  return { ok: true, status: item?.status?.lifeCycleStatus ?? null, item };
}

async function stopFfmpeg(stream) {
  try {
    stream.child.stdin?.write("q\n");
  } catch {
    // Ignore.
  }
  const finished = await Promise.race([stream.exit.then(() => true), sleep(25_000).then(() => false)]);
  if (!finished) {
    try {
      stream.child.kill("SIGINT");
    } catch {
      // Ignore.
    }
    await Promise.race([stream.exit, sleep(15_000)]);
    try {
      stream.child.kill("SIGKILL");
    } catch {
      // Ignore.
    }
  }
}

async function main(argv) {
  await loadEnvFile(path.join(ROOT, ".env.nature"));
  const options = parseArgs(argv);
  const env = process.env;

  if (options.check) {
    const creds = readCreds();
    const report = await checkLive(creds);
    console.log(JSON.stringify({ mode: "check", ...report }, null, 2));
    if (!report.liveEnabled) process.exitCode = 2;
    return;
  }

  const films = await resolveFilms(options);
  const liveGate = env.NATURE_LIVE === "true";
  const live = options.live && liveGate;
  const hours = Math.max(0.1, Number(options.hours) || 6);
  const window = options.chain ? chainWindow() : null;
  const plan = {
    mode: live ? "live" : "dry-run",
    liveGate,
    chain: options.chain,
    window: window ? { start: window.start.toISOString(), end: window.end.toISOString() } : null,
    hours,
    endsAt: new Date(Math.min(Date.now() + hours * 3600_000, window ? window.end.getTime() : Infinity)).toISOString(),
    title: options.title,
    privacy: options.privacy,
    films: films.map((f) => ({ file: path.relative(ROOT, f.file).replaceAll("\\", "/"), bytes: f.bytes })),
    loop: "The playlist repeats until the time window ends, then stops cleanly.",
  };
  console.log(JSON.stringify(plan, null, 2));
  if (!live) {
    console.log("Dry run only. Pass --live with NATURE_LIVE=true to stream.");
    return;
  }

  const creds = readCreds();
  const tokenHolder = await getToken(creds);
  const channel = await api(tokenHolder.accessToken, "GET", `${LIVE_API}/channels?part=id,snippet&mine=true`);
  const channelName = channel.payload?.items?.[0]?.snippet?.title ?? "the channel";

  const precheck = await api(tokenHolder.accessToken, "GET", `${RUNTIME_API}?part=id&mine=true&maxResults=1`);
  if (!precheck.ok) {
    throw new Error(explainLiveError(precheck) ?? `YouTube Live is not ready: ${errorText(precheck)}`);
  }

  const stream = await ensureReusableStream(tokenHolder.accessToken, options.title);
  const streamInfo = await api(tokenHolder.accessToken, "GET", `${LIVE_API}/liveStreams?part=id,cdn,status&id=${encodeURIComponent(stream.id)}`);
  const ingestion = streamInfo.payload?.items?.[0]?.cdn?.ingestionInfo ?? null;
  if (!ingestion?.ingestionAddress || !ingestion?.streamName) {
    throw new Error("YouTube did not return an RTMP ingestion address for the stream.");
  }

  // Chain mode: one broadcast lives for the whole 24h window (16:00 to 16:00
  // UTC). The first cloud block creates it; later blocks reconnect to the same
  // stream key and continue it, so viewers keep one watch page all day.
  const liveState = await readLiveState();
  let broadcastId = null;
  let resumed = false;
  let streamTitle = options.title;
  if (window && liveState.activeBroadcast?.id && liveState.activeBroadcast.windowEnd === window.end.toISOString()) {
    const current = await pollBroadcast(tokenHolder, creds, liveState.activeBroadcast.id);
    if (current.ok && ["created", "ready", "live", "testing"].includes(current.status)) {
      broadcastId = liveState.activeBroadcast.id;
      resumed = true;
      streamTitle = liveState.activeBroadcast.title || options.title;
      console.log(`Continuing the 24h broadcast: https://www.youtube.com/watch?v=${broadcastId} (status ${current.status})`);
    }
  }
  if (liveState.activeBroadcast?.id && liveState.activeBroadcast.id !== broadcastId) {
    const old = await pollBroadcast(tokenHolder, creds, liveState.activeBroadcast.id);
    if (old.ok && old.status && !["complete", "revoked"].includes(old.status)) {
      await api(tokenHolder.accessToken, "POST", `${RUNTIME_API}/transition?part=status&broadcastStatus=complete&id=${encodeURIComponent(liveState.activeBroadcast.id)}`).catch(() => {});
    }
  }

  if (!broadcastId) {
    const makeBody = (autoStop) => broadcastBody({
      title: options.title,
      description: options.description || `${options.title}\n\nCalm 4K nature scenes with a soft ambient score. No talking. Presented in 4K UHD (3840x2160). Footage is licensed stock, edited for Drift Into Nature.`,
      privacy: options.privacy,
      categoryId: options.categoryId,
      autoStop,
    });
    let created = await api(tokenHolder.accessToken, "POST", `${RUNTIME_API}?part=snippet,status,contentDetails`, makeBody(!options.chain));
    if (!created.ok && options.chain) {
      // Some channels refuse autoStop=false. Fall back: the broadcast closes when
      // a block ends, and the next block opens a new one for the rest of the day.
      console.log(`Could not keep the broadcast open between blocks (${errorText(created)}). Falling back to auto stop.`);
      created = await api(tokenHolder.accessToken, "POST", `${RUNTIME_API}?part=snippet,status,contentDetails`, makeBody(true));
    }
    if (!created.ok || !created.payload?.id) {
      throw new Error(explainLiveError(created) ?? `Could not create the live broadcast: ${errorText(created)}`);
    }
    broadcastId = created.payload.id;
    const bound = await api(tokenHolder.accessToken, "POST", `${RUNTIME_API}/bind?part=id,contentDetails&id=${encodeURIComponent(broadcastId)}&streamId=${encodeURIComponent(stream.id)}`);
    if (!bound.ok) {
      await api(tokenHolder.accessToken, "DELETE", `${RUNTIME_API}?id=${encodeURIComponent(broadcastId)}`).catch(() => {});
      throw new Error(`Could not bind the stream to the broadcast: ${errorText(bound)}`);
    }
    console.log(`Broadcast created on ${channelName}: https://www.youtube.com/watch?v=${broadcastId} (stream ${stream.created ? "created" : "reused"}, going live in a few seconds)`);
  }

  // A broadcast left in created/ready/testing on the same reusable stream keeps
  // the YouTube RTMP ingestion attached to it, so a new broadcast never flips
  // to live. Close any leftovers before streaming.
  try {
    const others = await api(tokenHolder.accessToken, "GET", `${RUNTIME_API}?part=id,status,contentDetails&mine=true&broadcastType=all&maxResults=50`);
    for (const item of others.payload?.items ?? []) {
      if (!item?.id || item.id === broadcastId) continue;
      const lifecycle = item.status?.lifeCycleStatus;
      if (!["created", "ready", "live", "testing"].includes(lifecycle)) continue;
      if (item.contentDetails?.boundStreamId !== stream.id) continue;
      await api(tokenHolder.accessToken, "POST", `${RUNTIME_API}/transition?part=status&broadcastStatus=complete&id=${encodeURIComponent(item.id)}`).catch(() => {});
      console.log(`Closed stale broadcast ${item.id} (${lifecycle}) bound to the same stream.`);
    }
  } catch {
    // Best effort; the stream attempt below still reports its own result.
  }

  if (window) {
    await writeLiveState({
      ...liveState,
      reusableStreamId: stream.id,
      activeBroadcast: {
        id: broadcastId,
        title: streamTitle,
        url: `https://www.youtube.com/watch?v=${broadcastId}`,
        windowStart: window.start.toISOString(),
        windowEnd: window.end.toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });
  }

  const workDir = path.join(ROOT, "tmp", "live");
  await mkdir(workDir, { recursive: true });
  const listFile = path.join(workDir, `playlist-${broadcastId}.txt`);
  await concatList(films, listFile);
  const startedAt = Date.now();
  const endAt = window ? Math.min(startedAt + hours * 3600_000, window.end.getTime()) : startedAt + hours * 3600_000;
  const ffmpeg = startFfmpeg({ listFile, rtmpUrl: ingestion.ingestionAddress, streamKey: ingestion.streamName });

  let liveSeen = false;
  let endReason = "time window reached";
  let lastStatus = "ready";
  let failure = null;

  try {
    while (true) {
      const elapsed = (Date.now() - startedAt) / 1000;
      const remainingMs = endAt - Date.now();
      if (remainingMs <= 0) break;
      await sleep(Math.min(options.pollSeconds * 1000, remainingMs));
      const state = await pollBroadcast(tokenHolder, creds, broadcastId);
      const ffmpegExit = await Promise.race([ffmpeg.exit, sleep(10).then(() => null)]);
      if (ffmpegExit) {
        failure = `FFmpeg stopped early (code ${ffmpegExit.code}). ${ffmpeg.log().join(" | ")}`.slice(0, 600);
        endReason = "ffmpeg exited";
        break;
      }
      if (!state.ok) {
        if (elapsed < 120) continue;
        endReason = "YouTube status check failed";
        failure = state.error;
        break;
      }
      lastStatus = state.status ?? lastStatus;
      if (lastStatus === "live") liveSeen = true;
      if (lastStatus === "complete" || lastStatus === "revoked" || lastStatus === "testing") {
        endReason = `broadcast ended by YouTube (${lastStatus})`;
        break;
      }
      if (!liveSeen && elapsed > 180) {
        endReason = "stream did not reach YouTube";
        failure = `YouTube still shows '${lastStatus}' 3 minutes after FFmpeg started. Check the RTMP connection. FFmpeg: ${ffmpeg.log().join(" | ")}`.slice(0, 1200);
        break;
      }
      if (Date.now() >= endAt) break;
    }
  } finally {
    await stopFfmpeg(ffmpeg);
  }

  // In chain mode a block that stops before the 24h window ends leaves the
  // broadcast live: the next cloud block reconnects to the same stream key.
  const windowDone = Boolean(window) && Date.now() >= window.end.getTime() - 20_000;
  const handover = Boolean(window) && !windowDone;

  // Complete the broadcast if YouTube has not closed it yet.
  try {
    if (handover) {
      console.log("Block done before the 24h window end. The broadcast stays live for the next cloud block.");
    } else {
    const state = await pollBroadcast(tokenHolder, creds, broadcastId);
    if (state.status && state.status !== "complete" && state.status !== "revoked") {
      let waitLeft = 120;
      while (waitLeft > 0) {
        await sleep(5000);
        waitLeft -= 5;
        const next = await pollBroadcast(tokenHolder, creds, broadcastId);
        if (next.status === "complete" || next.status === "revoked") break;
      }
      const finalState = await pollBroadcast(tokenHolder, creds, broadcastId);
      if (finalState.status !== "complete" && finalState.status !== "revoked") {
        await api(tokenHolder.accessToken, "POST", `${RUNTIME_API}/transition?part=status&broadcastStatus=complete&id=${encodeURIComponent(broadcastId)}`);
      }
    }
    }
  } catch {
    // The report still records the stream attempt.
  }

  // Clear the 24h state after the window ends so the next window starts fresh.
  if (window && windowDone) {
    try {
      const latest = await readLiveState();
      if (latest.activeBroadcast?.id === broadcastId) await writeLiveState({ ...latest, activeBroadcast: null });
    } catch {
      // The next block still checks the broadcast status before it resumes.
    }
  }

  const report = {
    schemaVersion: 1,
    kind: "nature-live",
    channel: channelName,
    broadcastId,
    url: `https://www.youtube.com/watch?v=${broadcastId}`,
    startedAt: new Date(startedAt).toISOString(),
    endedAt: new Date().toISOString(),
    hours: Math.round(((Date.now() - startedAt) / 3600_000) * 100) / 100,
    liveSeen,
    endReason,
    failure,
    chain: Boolean(options.chain),
    resumed,
    handover,
    windowStart: window ? window.start.toISOString() : null,
    windowEnd: window ? window.end.toISOString() : null,
    films: films.map((f) => path.relative(ROOT, f.file).replaceAll("\\", "/")),
    title: streamTitle,
  };
  await mkdir(REPORT_DIR, { recursive: true });
  await writeFile(path.join(REPORT_DIR, `live-${broadcastId}.json`), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(report, null, 2));
  if (failure) process.exitCode = 1;
}

main(process.argv).catch((error) => {
  console.error(String(error?.message ?? error));
  process.exitCode = 1;
});
