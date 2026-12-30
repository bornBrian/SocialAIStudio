/**
 * Audio plan builder.
 *
 * Pure functions that describe an FFmpeg audio graph for music beds, sound
 * effects, voiceover with side-chain ducking, fades and loudness
 * normalisation. The caller owns input indices and file paths, which keeps the
 * graph unit-testable and lets the renderer stay a thin executor.
 *
 * The plan is always optional: when no audio assets resolve, `enabled` is
 * false and the renderer produces a silent video exactly as before.
 */

export const AUDIO_CHANNELS = 2;
export const AUDIO_SAMPLE_RATE = 48000;

function round(value, places = 3) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/**
 * @param {object} options
 * @param {number} options.duration            total reel length in seconds
 * @param {number} options.firstInputIndex     ffmpeg input index of first audio file
 * @param {Array}  [options.music]             [{path, volume, start, fadeIn, fadeOut, loop}]
 * @param {Array}  [options.sfx]               [{path, time, volume, fadeOut}]
 * @param {object} [options.voiceover]         {path, volume, start, duckMusic}
 * @param {object} [options.ducking]
 * @param {number} [options.targetLoudnessLufs]
 * @param {number} [options.truePeakDb]
 * @param {string} [options.musicBusLabel]
 */
export function buildAudioPlan({
  duration,
  firstInputIndex = 0,
  music = [],
  sfx = [],
  voiceover = null,
  ducking = {},
  targetLoudnessLufs = -14,
  truePeakDb = -1.5,
  sampleRate = AUDIO_SAMPLE_RATE,
}) {
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error("Audio plan needs a positive video duration.");
  }

  const warnings = [];
  const inputs = [];
  const filters = [];

  let nextInput = firstInputIndex;

  const register = (entry, kind) => {
    if (!entry || typeof entry.path !== "string" || entry.path === "") {
      warnings.push(`Skipped ${kind} entry without a file path.`);
      return null;
    }

    const index = nextInput;
    nextInput += 1;

    inputs.push({
      path: entry.path,
      loop: entry.loop === true,
      rate: sampleRate,
      channels: AUDIO_CHANNELS,
    });

    return index;
  };

  const musicBeds = [];

  for (const [position, track] of music.entries()) {
    const input = register(track, `music track ${position + 1}`);

    if (input === null) continue;

    const volume = track.volume ?? 0.3;
    const start = Math.max(0, track.start ?? 0);
    const fadeIn = Math.min(track.fadeIn ?? 0.8, duration / 3);
    const fadeOut = Math.min(track.fadeOut ?? 1.5, duration / 3);
    const fadeOutStart = Math.max(0, duration - fadeOut);
    const label = `music${position}`;
    // `atrim` accepts absolute source timestamps. A chosen music section must
    // end at start + programme duration, not at the programme duration itself.
    const parts = [
      `atrim=start=${round(start)}:end=${round(start + duration)}`,
      "asetpts=PTS-STARTPTS",
      `volume=${round(volume)}`,
    ];

    if (fadeIn > 0) parts.push(`afade=t=in:st=0:d=${round(fadeIn)}`);

    if (fadeOut > 0) {
      parts.push(`afade=t=out:st=${round(fadeOutStart)}:d=${round(fadeOut)}`);
    }

    filters.push(`[${input}:a]${parts.join(",")}[${label}]`);
    musicBeds.push(label);
  }

  let bedLabel = null;

  if (musicBeds.length === 1) {
    bedLabel = musicBeds[0];
  } else if (musicBeds.length > 1) {
    filters.push(
      `${musicBeds.map((label) => `[${label}]`).join("")}` +
        `amix=inputs=${musicBeds.length}:duration=longest:dropout_transition=0:normalize=0[musicbed]`,
    );
    bedLabel = "musicbed";
  }

  let voiceLabel = null;
  let voiceMixLabel = null;

  if (voiceover) {
    const input = register(voiceover, "voiceover");

    if (input !== null) {
      const startMs = Math.round(Math.max(0, voiceover.start ?? 0) * 1000);
      const volume = voiceover.volume ?? 1;

      filters.push(
        `[${input}:a]atrim=end=${round(duration)},asetpts=PTS-STARTPTS,` +
          `volume=${round(volume)},` +
          `adelay=${startMs}|${startMs}[voice]`,
      );

      voiceLabel = "voice";
    }
  }

  if (bedLabel && voiceLabel && voiceover?.duckMusic !== false) {
    const threshold = ducking.threshold ?? 0.03;
    const ratio = ducking.ratio ?? 6;
    const attack = ducking.attackMs ?? 20;
    const release = ducking.releaseMs ?? 260;
    const makeup = ducking.makeup ?? 1;

    // A filter label can only be consumed once: split the voice feed so one
    // copy drives the side-chain and the other is mixed into the output.
    filters.push(`[${voiceLabel}]asplit=2[voiceDuck][voiceMix]`);

    filters.push(
      `[${bedLabel}][voiceDuck]sidechaincompress=` +
        `threshold=${round(threshold, 4)}:ratio=${round(ratio)}:` +
        `attack=${round(attack, 1)}:release=${round(release, 1)}:` +
        `makeup=${round(makeup, 2)}:level_sc=1[musicducked]`,
    );

    bedLabel = "musicducked";
    voiceMixLabel = "voiceMix";
  } else {
    voiceMixLabel = voiceLabel;
  }

  const sfxLabels = [];

  for (const [position, cue] of sfx.entries()) {
    if (!Number.isFinite(cue.time) || cue.time < 0 || cue.time > duration) {
      warnings.push(
        `Skipped sound effect ${position + 1}: time ${cue.time} is outside the video.`,
      );
      continue;
    }

    const input = register(cue, `sound effect ${position + 1}`);

    if (input === null) continue;

    const startMs = Math.round(cue.time * 1000);
    const volume = cue.volume ?? 0.7;
    const fadeOut = cue.fadeOut ?? 0.25;
    const label = `sfx${position}`;

    filters.push(
      `[${input}:a]atrim=end=${round(duration - cue.time)},asetpts=PTS-STARTPTS,` +
        `volume=${round(volume)}` +
        (fadeOut > 0 ? `,afade=t=out:st=0:d=${round(fadeOut)}` : "") +
        `,adelay=${startMs}|${startMs}[${label}]`,
    );

    sfxLabels.push(label);
  }

  const mixInputs = [];

  if (bedLabel) mixInputs.push(bedLabel);
  if (voiceMixLabel) mixInputs.push(voiceMixLabel);
  mixInputs.push(...sfxLabels);

  const enabled = mixInputs.length > 0;

  if (!enabled) {
    if (music.length || sfx.length || voiceover) {
      warnings.push("No usable audio files were provided; rendering a silent video.");
    }

    return {
      enabled: false,
      inputs: [],
      filters: [],
      warnings,
      outputLabel: null,
      duration,
      sampleRate,
    };
  }

  let premix;

  if (mixInputs.length === 1) {
    premix = mixInputs[0];
  } else {
    filters.push(
      `${mixInputs.map((label) => `[${label}]`).join("")}` +
        `amix=inputs=${mixInputs.length}:duration=longest:dropout_transition=0:normalize=0[premix]`,
    );
    premix = "premix";
  }

  filters.push(
    `[${premix}]` +
      `loudnorm=I=${round(targetLoudnessLufs, 1)}:` +
      `TP=${round(truePeakDb, 1)}:LRA=11,` +
      // loudnorm emits inter-sample peaks that the 160k AAC encode can push
      // above 0 dBFS. Resample to the delivery rate and cap sample peaks with
      // auto-level disabled, keeping the encoded true peak safely below 0.
      `aresample=${sampleRate},` +
      `alimiter=limit=0.6:level=0,` +
      `atrim=end=${round(duration)},asetpts=PTS-STARTPTS[aout]`,
  );

  return {
    enabled: true,
    inputs,
    filters,
    warnings,
    outputLabel: "aout",
    duration,
    sampleRate,
  };
}

/** Seconds -> `HH:MM:SS,mmm` for SRT. */
export function formatSrtTimestamp(seconds) {
  const clamped = Math.max(0, seconds);
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const millis = Math.round((clamped - Math.floor(clamped)) * 1000);
  const pad = (value, size = 2) => String(value).padStart(size, "0");

  return `${pad(hours)}:${pad(minutes)}:${pad(secs)},${pad(millis, 3)}`;
}

/**
 * Builds an SRT sidecar for voiceover cues. Burn-in is intentionally not done
 * here: platform UI caption safe zones differ from FFmpeg's assumptions, so the
 * plan is to render a sidecar and burn captions only after layout review.
 */
export function buildSrt(cues = []) {
  const usable = cues
    .filter(
      (cue) =>
        Number.isFinite(cue.start) &&
        Number.isFinite(cue.end) &&
        cue.end > cue.start &&
        typeof cue.text === "string" &&
        cue.text.trim() !== "",
    )
    .sort((a, b) => a.start - b.start);

  return usable
    .map((cue, index) => {
      const text = cue.text.trim();
      return `${index + 1}\n${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}\n${text}\n`;
    })
    .join("\n");
}
