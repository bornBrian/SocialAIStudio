#!/usr/bin/env node
/**
 * Football Plays scriptwriter: research pack -> prompt -> storyboard.
 *
 * Builds the full writing prompt from four inputs:
 *   1. config/prompts/football/master-v1.md       (the rules)
 *   2. config/channels/footbaplays.json           (the channel)
 *   3. data/football/viewer-psychology.json       (the brain: principles, arcs, hooks)
 *   4. data/football/research/<topic>/research.json (facts, headlines, images)
 *   plus data/niche-mining/football/lessons.json   (lessons from our own analytics)
 *
 * With --preview it writes the prompt to tmp/ so any LLM (or a person) can use
 * it. Else it calls a local Ollama model (free), validates the storyboard with
 * the same hard checks the studio uses, and sends errors back for a repair
 * pass (up to 3 attempts). If Ollama is not running, it says so and keeps the
 * prompt file.
 *
 * Usage:
 *   node deploy/football-script.mjs --topic vinicius-junior --preview
 *   node deploy/football-script.mjs --topic vinicius-junior --out data/football/stories/vinicius-bench/storyboard.json
 *   node deploy/football-script.mjs --topic vinicius-junior --model qwen2.5:7b --ollama http://127.0.0.1:11434
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateFootballStory } from "./football-studio.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const options = {
    topic: null,
    research: null,
    out: null,
    promptOut: null,
    preview: false,
    model: process.env.FOOTBALL_LLM_MODEL || "qwen2.5:7b",
    ollama: process.env.OLLAMA_URL || "http://127.0.0.1:11434",
    attempts: 3,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === "--topic") options.topic = argv[++i];
    else if (k === "--research") options.research = argv[++i];
    else if (k === "--out") options.out = argv[++i];
    else if (k === "--prompt-out") options.promptOut = argv[++i];
    else if (k === "--preview") options.preview = true;
    else if (k === "--model") options.model = argv[++i];
    else if (k === "--ollama") options.ollama = argv[++i];
    else if (k === "--attempts") options.attempts = Number(argv[++i]) || 3;
    else if (k === "--help" || k === "-h") options.help = true;
  }
  return options;
}

async function exists(file) {
  try {
    await readFile(file);
    return true;
  } catch {
    return false;
  }
}

async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    return fallback;
  }
}

function parseJsonLoose(text) {
  const raw = String(text ?? "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : raw;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

function researchSummary(pack) {
  const lines = [];
  lines.push(`# Research pack: ${pack.topic}`);
  lines.push(`Wikipedia: ${pack.wikipedia?.url ?? "n/a"}`);
  lines.push("");
  if (pack.wikipedia?.summary) lines.push(`## Summary\n${pack.wikipedia.summary}\n`);
  for (const section of (pack.wikipedia?.sections ?? []).slice(0, 12)) {
    lines.push(`## ${section.heading}\n${section.text}\n`);
  }
  if (pack.news?.length) {
    lines.push("## Recent headlines (Google News RSS dates in UTC)");
    for (const item of pack.news) lines.push(`- ${item.published?.slice(0, 10) ?? "date?"} - ${item.title}${item.source?.name ? ` (${item.source.name})` : ""}`);
    lines.push("");
  }
  if (pack.images?.length) {
    lines.push("## Credit-ready images (use only these imageFile names)");
    for (const image of pack.images) {
      if (image.file) lines.push(`- imageFile: ${path.basename(image.file)} | ${image.creditLine} | ${image.license}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function psychologySummary(psy) {
  const lines = [];
  lines.push("# Viewer psychology (use it: one principle drives the cold open, two or three shape the middle)");
  for (const p of psy.principles ?? []) {
    lines.push(`- [${p.id}] ${p.name}: ${p.summary} Rule: ${p.scriptRule}`);
  }
  if (psy.hookTypes?.length) {
    lines.push("\n## Hook types");
    for (const h of psy.hookTypes) lines.push(`- [${h.id}] ${h.example} (best for: ${h.bestFor})`);
  }
  if (psy.storyArcs?.length) {
    lines.push("\n## Story arcs");
    for (const a of psy.storyArcs) lines.push(`- [${a.id}] ${a.name}: ${a.structure.join(" -> ")}. Use when: ${a.useWhen}`);
  }
  if (psy.titlePatterns?.length) {
    lines.push("\n## Title patterns");
    for (const t of psy.titlePatterns) lines.push(`- [${t.id}] ${t.pattern} (${t.note})`);
  }
  if (psy.retentionDevices?.length) {
    lines.push("\n## Retention devices");
    for (const d of psy.retentionDevices) lines.push(`- ${d}`);
  }
  if (psy.thumbnailPatterns?.length) {
    lines.push("\n## Thumbnail rules");
    for (const d of psy.thumbnailPatterns) lines.push(`- ${d}`);
  }
  return lines.join("\n");
}

export async function buildPrompt({ topic, researchFile }) {
  const master = await readFile(path.join(ROOT, "config", "prompts", "football", "master-v1.md"), "utf8");
  const channel = await readJson(path.join(ROOT, "config", "channels", "footbaplays.json"));
  const psy = await readJson(path.join(ROOT, "data", "football", "viewer-psychology.json"));
  const pack = await readJson(researchFile);
  if (!pack) throw new Error(`Research pack not found: ${researchFile}. Run deploy/football-web-mine.mjs first.`);
  const lessons = await readJson(path.join(ROOT, "data", "niche-mining", "football", "lessons.json"), { lessons: [] });

  const channelBrief = [
    `Channel: ${channel.channel?.name} (${channel.channel?.handle})`,
    `Promise: ${channel.positioning?.promise}`,
    `Audience: ${channel.positioning?.audience}`,
    `Tone: ${(channel.positioning?.tone ?? []).join(", ")}`,
    `Pillars: ${(channel.positioning?.pillars ?? []).join("; ")}`,
    `Avoid: ${(channel.positioning?.avoid ?? []).join("; ")}`,
    `Script length: ${channel.scriptRules?.minWords}-${channel.scriptRules?.maxWords} words, ${channel.scriptRules?.sceneCount?.join("-")} scenes, ${channel.scriptRules?.sceneSeconds?.join("-")} seconds per scene, title max ${channel.scriptRules?.titleMaxChars} chars.`,
    `Required disclaimer line: ${channel.scriptRules?.requiredDisclaimer}`,
    `Banned phrases (never use): ${(channel.scriptRules?.forbiddenPhrases ?? []).join("; ")}`,
    `Visual types allowed: ${(channel.visuals?.allowedVisualTypes ?? []).join(", ")}`,
    `Music moods: ${Object.keys(channel.audio?.musicMoods ?? {}).join(", ")}`,
    `SFX cues: ${Object.keys(channel.audio?.sfxCues ?? {}).join(", ")}`,
    `Visual style: dark green, warm cream serif type, gold accent (#E8C547). Palette ${JSON.stringify(channel.visuals?.palette ?? {})}`,
    `Monetisation safety: ${(channel.monetizationSafety?.rules ?? []).join(" ")}`,
  ].join("\n");

  const lessonText = (lessons.lessons ?? []).length
    ? `# Lessons from our own analytics (apply all with applied=false)\n${JSON.stringify(lessons.lessons.filter((l) => l.applied === false), null, 1)}`
    : "# Lessons from our own analytics\nNone yet (first film).";

  const prompt = [
    master,
    "\n---\n# CHANNEL PROFILE\n" + channelBrief,
    "\n# VIEWER PSYCHOLOGY DATASET\n" + psychologySummary(psy),
    "\n# RESEARCH PACK (today's facts)\n" + researchSummary(pack),
    "\n" + lessonText,
    `\n\nWrite the storyboard for topic "${topic}". Return only the JSON object.`,
  ].join("\n");
  return { prompt, pack, channel };
}

async function ollamaChat({ ollama, model, messages }) {
  let response;
  try {
    response = await fetch(`${ollama.replace(/\/$/, "")}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages, stream: false, options: { temperature: 0.6, num_ctx: 16384 } }),
      signal: AbortSignal.timeout(600_000),
    });
  } catch (error) {
    throw new Error(`Ollama is not reachable at ${ollama} (${error.message}). Install Ollama, run 'ollama serve' and 'ollama pull qwen2.5:7b', or use --preview and give the prompt to another LLM.`);
  }
  if (!response.ok) throw new Error(`Ollama HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  const data = await response.json();
  return String(data?.message?.content ?? data?.response ?? "");
}

async function main() {
  const options = parseArgs(process.argv);
  if (!options.topic || options.help) {
    console.error("Usage: node deploy/football-script.mjs --topic <topic-slug> [--preview] [--out <file>] [--model qwen2.5:7b]");
    process.exitCode = options.help ? 0 : 1;
    return;
  }
  const researchFile = options.research ? path.resolve(ROOT, options.research) : path.join(ROOT, "data", "football", "research", options.topic, "research.json");
  const { prompt, channel } = await buildPrompt({ topic: options.topic, researchFile });
  const promptFile = options.promptOut ? path.resolve(ROOT, options.promptOut) : path.join(ROOT, "tmp", `football-prompt-${options.topic}.md`);
  await mkdir(path.dirname(promptFile), { recursive: true });
  await writeFile(promptFile, prompt, "utf8");
  console.log(`Prompt ready: ${path.relative(ROOT, promptFile).replaceAll("\\", "/")} (${prompt.length} chars)`);
  if (options.preview) return;

  const messages = [
    { role: "system", content: "You are a strict JSON API for a football video studio. You answer with one JSON object only, no comment, no markdown." },
    { role: "user", content: prompt },
  ];
  const outFile = options.out ? path.resolve(ROOT, options.out) : path.join(ROOT, "data", "football", "stories", options.topic, "storyboard.json");
  for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
    console.log(`Ollama ${options.model}, attempt ${attempt}/${options.attempts} ...`);
    const reply = await ollamaChat({ ollama: options.ollama, model: options.model, messages });
    const story = parseJsonLoose(reply);
    if (!story) {
      messages.push({ role: "assistant", content: reply.slice(0, 4000) });
      messages.push({ role: "user", content: "That was not valid JSON. Return the complete JSON object only." });
      continue;
    }
    const check = validateFootballStory(story, channel);
    if (check.ok) {
      story.channel = channel.channel?.slug;
      story.topic = options.topic;
      story.generatedAt = new Date().toISOString();
      await mkdir(path.dirname(outFile), { recursive: true });
      await writeFile(outFile, `${JSON.stringify(story, null, 2)}\n`, "utf8");
      console.log(`Saved storyboard: ${path.relative(ROOT, outFile).replaceAll("\\", "/")} (${check.stats.scenes} scenes, ${check.stats.words} words, ${check.warnings.length} warnings)`);
      for (const w of check.warnings) console.log(`  warning: ${w}`);
      return;
    }
    console.log(`  ${check.errors.length} validation error(s): ${check.errors.slice(0, 5).join(" | ")}`);
    messages.push({ role: "assistant", content: reply.slice(0, 12000) });
    messages.push({ role: "user", content: `The storyboard has these errors:\n- ${check.errors.join("\n- ")}\nReturn the full corrected JSON object only.` });
  }
  throw new Error(`No valid storyboard after ${options.attempts} attempts. Prompt kept at ${path.relative(ROOT, promptFile)}.`);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  main().catch((error) => {
    console.error(String(error?.message ?? error));
    process.exitCode = 1;
  });
}
