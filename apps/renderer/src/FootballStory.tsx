import type { FC, ReactNode } from "react";
import {
  AbsoluteFill,
  Composition,
  Easing,
  Img,
  Sequence,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

const INK = "#F4F0E6";
const MUTED = "#9AA79D";
const ACCENT = "#E8C547";
const GOOD = "#3DDC97";
const SERIF = "Georgia, 'Times New Roman', serif";
const SANS = "Bahnschrift, 'Segoe UI', Arial, sans-serif";

export type FootballScene = {
  id: number;
  chapter: string;
  startFrame: number;
  durationInFrames: number;
  visualType: string;
  data: Record<string, unknown>;
};

export type FootballStoryProps = {
  scenes: FootballScene[];
  totalFrames: number;
  slug?: string;
  title?: string;
};

const clamp = { extrapolateLeft: "clamp" as const, extrapolateRight: "clamp" as const };

const easeOut = Easing.out(Easing.cubic);

function appear(frame: number, delay = 0, span = 14) {
  const p = interpolate(frame, [delay, delay + span], [0, 1], { ...clamp, easing: easeOut });
  return { p, y: (1 - p) * 34 };
}

/* ------------------------------------------------------------------ */
/* Shared shell                                                        */
/* ------------------------------------------------------------------ */

const SceneShell: FC<{ children: ReactNode; durationInFrames: number; index: number }> = ({ children, durationInFrames, index }) => {
  const frame = useCurrentFrame();
  const fadeIn = interpolate(frame, [0, 8], [0, 1], clamp);
  const fadeOut = interpolate(frame, [durationInFrames - 7, durationInFrames], [1, 0], clamp);
  const scale = interpolate(frame, [0, durationInFrames], [1, 1.022], clamp);
  const drift = index % 2 === 0 ? 1 : -1;
  return (
    <AbsoluteFill style={{ opacity: Math.min(fadeIn, fadeOut), transform: `scale(${scale}) translateX(${(1 - fadeIn) * 10 * drift}px)` }}>
      {children}
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* 1. Kinetic typography                                               */
/* ------------------------------------------------------------------ */

const KineticTypography: FC<{ data: Record<string, unknown>; durationInFrames: number }> = ({ data }) => {
  const frame = useCurrentFrame();
  const lines = (Array.isArray(data.lines) ? data.lines : [String(data.text ?? "")]).map(String).filter(Boolean);
  const kicker = data.kicker ? String(data.kicker) : null;
  const biggest = Math.max(...lines.map((l) => l.length), 1);
  const size = Math.max(84, Math.min(176, Math.round(132 * (20 / Math.max(20, biggest)))));
  const maxWidth = lines.length ? Math.max(...lines.map((l) => l.length)) : 10;
  const fontSize = Math.max(70, Math.min(size + 24, Math.round(1750 / Math.max(6, maxWidth * 0.52))));
  const bar = interpolate(frame, [10, 30], [0, 220], { ...clamp, easing: easeOut });
  return (
    <AbsoluteFill style={{ justifyContent: "center", padding: "0 132px" }}>
      {kicker ? (
        <div
          style={{
            fontFamily: SANS,
            fontSize: 28,
            letterSpacing: 6,
            color: ACCENT,
            textTransform: "uppercase",
            marginBottom: 34,
            opacity: appear(frame, 0, 10).p,
            display: "flex",
            alignItems: "center",
            gap: 18,
          }}
        >
          <span style={{ width: 44, height: 3, background: ACCENT, display: "inline-block" }} />
          {kicker}
        </div>
      ) : null}
      {lines.map((line, i) => {
        const a = appear(frame, 3 + i * 6, 16);
        const accented = i === 1 || (lines.length === 1 && data.accent === true);
        return (
          <div key={i} style={{ overflow: "hidden", paddingBottom: 6 }}>
            <div
              style={{
                fontFamily: SERIF,
                fontWeight: 700,
                fontSize,
                lineHeight: 1.04,
                letterSpacing: -2,
                color: accented ? ACCENT : INK,
                transform: `translateY(${(1 - a.p) * 105}%)`,
              }}
            >
              {line}
            </div>
          </div>
        );
      })}
      <div style={{ height: 4, width: bar, background: ACCENT, marginTop: 34, opacity: 0.9 }} />
      <div style={{ height: 40 }} />
      {typeof data.value === "string" || typeof data.value === "number" ? (
        (() => {
          const a = appear(frame, 12, 16);
          return (
            <div style={{ fontFamily: SANS, fontSize: 40, letterSpacing: 2, color: MUTED, opacity: a.p, transform: `translateY(${a.y}px)` }}>
              {String(data.value)}
            </div>
          );
        })()
      ) : null}
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* 2. Illustration plate (drawn motifs)                                */
/* ------------------------------------------------------------------ */

const draw = (frame: number, delay: number, span = 22) => {
  const p = interpolate(frame, [delay, delay + span], [0, 1], { ...clamp, easing: easeOut });
  return { opacity: p, dash: `${1000 * p} 1000`, scale: 0.94 + 0.06 * p };
};

const Motif: FC<{ kind: string; frame: number }> = ({ kind, frame }) => {
  const common = { fill: "none", stroke: INK, strokeWidth: 5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (kind === "contract") {
    const l1 = draw(frame, 4, 20);
    const l2 = draw(frame, 10, 20);
    const l3 = draw(frame, 16, 20);
    const l4 = draw(frame, 22, 20);
    const seal = draw(frame, 26, 18);
    return (
      <svg viewBox="0 0 760 760" width="760" height="760">
        <g transform="rotate(-4 380 380)">
          <rect x="150" y="70" width="460" height="620" rx="14" fill="#0E2018" stroke="rgba(244,240,230,0.35)" strokeWidth="3" {...l1} />
          <rect x="150" y="70" width="460" height="620" rx="14" fill="none" stroke={ACCENT} strokeWidth="3" strokeDasharray={l2.dash} opacity={l2.opacity * 0.6} />
          <line x1="210" y1="170" x2={210 + 340 * l1.opacity} y2="170" stroke={INK} strokeWidth="7" strokeLinecap="round" />
          <line x1="210" y1="230" x2={210 + 260 * l2.opacity} y2="230" stroke="rgba(244,240,230,0.55)" strokeWidth="5" strokeLinecap="round" />
          <line x1="210" y1="282" x2={210 + 300 * l2.opacity} y2="282" stroke="rgba(244,240,230,0.55)" strokeWidth="5" strokeLinecap="round" />
          <line x1="210" y1="334" x2={210 + 220 * l3.opacity} y2="334" stroke="rgba(244,240,230,0.55)" strokeWidth="5" strokeLinecap="round" />
          <line x1="210" y1="386" x2={210 + 190 * l3.opacity} y2="386" stroke="rgba(244,240,230,0.55)" strokeWidth="5" strokeLinecap="round" />
          <path d="M210 540 C 250 505, 285 575, 325 535 S 400 500, 435 545" fill="none" stroke={ACCENT} strokeWidth="7" strokeLinecap="round" strokeDasharray={l4.dash} opacity={l4.opacity} />
          <line x1="210" y1="610" x2="480" y2="610" stroke="rgba(244,240,230,0.3)" strokeWidth="3" />
        </g>
        <g opacity={seal.opacity} transform={`translate(${380 + (1 - seal.opacity) * 20}, ${380})`}>
          <circle cx="182" cy="70" r="62" fill={ACCENT} />
          <text x="182" y="86" textAnchor="middle" fontFamily={SERIF} fontWeight="700" fontSize="48" fill="#0B1712">
            2032
          </text>
        </g>
      </svg>
    );
  }
  if (kind === "bench") {
    const sit = draw(frame, 8, 22);
    const light = draw(frame, 2, 26);
    return (
      <svg viewBox="0 0 760 760" width="760" height="760">
        <line x1="90" y1="250" x2="670" y2="250" stroke={ACCENT} strokeWidth="4" strokeDasharray={light.dash} opacity={light.opacity * 0.7} />
        <line x1="120" y1="250" x2="640" y2="250" stroke="rgba(244,240,230,0.14)" strokeWidth="120" opacity={light.opacity * 0.35} />
        <rect x="120" y="330" width="520" height="44" rx="14" fill={ACCENT} opacity={sit.opacity} />
        <rect x="160" y="374" width="20" height="170" rx="6" fill="rgba(244,240,230,0.45)" opacity={sit.opacity} />
        <rect x="580" y="374" width="20" height="170" rx="6" fill="rgba(244,240,230,0.45)" opacity={sit.opacity} />
        <rect x="236" y="360" width="288" height="30" rx="12" fill="rgba(10,22,16,0.9)" />
        <g opacity={sit.opacity} transform={`translate(0, ${(1 - sit.opacity) * 26})`}>
          <circle cx="380" cy="470" r="42" fill="none" stroke={INK} strokeWidth="6" />
          <path d="M330 580 L 340 520 Q 380 500, 420 520 L 432 580" fill="none" stroke={INK} strokeWidth="6" strokeLinejoin="round" />
          <path d="M352 560 L 352 640 M 408 560 L 408 640" stroke={INK} strokeWidth="6" strokeLinecap="round" />
        </g>
        <circle cx="520" cy="640" r="34" fill="none" stroke={ACCENT} strokeWidth="5" />
        <path d="M520 616 l14 12 -8 18 -14 -2 -8 -16 z" fill="none" stroke={ACCENT} strokeWidth="4" />
      </svg>
    );
  }
  if (kind === "trophy") {
    const t = draw(frame, 4, 24);
    return (
      <svg viewBox="0 0 760 760" width="760" height="760" {...common}>
        <g opacity={t.opacity} transform={`translate(380 380) scale(${t.scale}) translate(-380 -380)`}>
          <path d="M250 150 H 510 V 300 C 510 420, 440 480, 380 500 C 320 480, 250 420, 250 300 Z" fill="#0E2018" stroke={ACCENT} strokeWidth="6" />
          <path d="M250 190 C 160 190, 150 320, 255 350" fill="none" stroke={ACCENT} strokeWidth="6" />
          <path d="M510 190 C 600 190, 610 320, 505 350" fill="none" stroke={ACCENT} strokeWidth="6" />
          <rect x="352" y="500" width="56" height="86" fill="#0E2018" stroke={ACCENT} strokeWidth="6" />
          <rect x="280" y="586" width="200" height="40" rx="10" fill="#0E2018" stroke={ACCENT} strokeWidth="6" />
          <path d="M380 230 l22 46 50 7 -36 35 9 50 -45 -24 -45 24 9 -50 -36 -35 50 -7 z" fill="none" stroke={INK} strokeWidth="5" />
        </g>
      </svg>
    );
  }
  if (kind === "stadium") {
    const a = draw(frame, 2, 24);
    return (
      <svg viewBox="0 0 760 760" width="760" height="760">
        <g opacity={a.opacity}>
          <ellipse cx="380" cy="470" rx="300" ry="120" fill="#0D2A1C" stroke="rgba(244,240,230,0.5)" strokeWidth="4" />
          <ellipse cx="380" cy="470" rx="190" ry="74" fill="none" stroke="rgba(244,240,230,0.35)" strokeWidth="3" />
          <ellipse cx="380" cy="470" rx="120" ry="46" fill="none" stroke={INK} strokeWidth="3" />
          <line x1="380" y1="424" x2="380" y2="516" stroke={INK} strokeWidth="3" />
          <line x1="90" y1="250" x2="30" y2="120" stroke={ACCENT} strokeWidth="5" />
          <line x1="670" y1="250" x2="730" y2="120" stroke={ACCENT} strokeWidth="5" />
          <circle cx="30" cy="120" r="12" fill={ACCENT} />
          <circle cx="730" cy="120" r="12" fill={ACCENT} />
          <path d="M30 120 L 260 470 M 730 120 L 500 470" stroke={ACCENT} strokeWidth="2" strokeDasharray="6 14" opacity="0.5" />
          <path d="M60 470 Q 380 250 700 470" fill="none" stroke="rgba(244,240,230,0.3)" strokeWidth="4" />
        </g>
      </svg>
    );
  }
  // Default: ball.
  const b = draw(frame, 4, 24);
  return (
    <svg viewBox="0 0 760 760" width="760" height="760">
      <g opacity={b.opacity} transform={`translate(380 380) scale(${b.scale}) rotate(${frame * 0.35}) translate(-380 -380)`}>
        <circle cx="380" cy="380" r="230" fill="none" stroke={INK} strokeWidth="7" />
        <path d="M380 250 l80 58 -30 94 h-100 l-30 -94 z" fill="none" stroke={ACCENT} strokeWidth="6" />
        <path d="M380 250 L 380 150 M 460 308 L 560 285 M 430 402 L 500 490 M 330 402 L 260 490 M 300 308 L 200 285" stroke={INK} strokeWidth="6" strokeLinecap="round" />
        <path d="M380 610 L 380 548 M 190 380 L 268 380 M 570 380 L 492 380" stroke="rgba(244,240,230,0.5)" strokeWidth="5" />
      </g>
    </svg>
  );
};

const IllustrationPlate: FC<{ data: Record<string, unknown>; durationInFrames: number }> = ({ data }) => {
  const frame = useCurrentFrame();
  const kicker = data.kicker ? String(data.kicker) : null;
  const title = String(data.title ?? "");
  const caption = data.caption ? String(data.caption) : "";
  const a = appear(frame, 6, 18);
  return (
    <AbsoluteFill style={{ flexDirection: "row", alignItems: "center", padding: "0 110px", gap: 40 }}>
      <div style={{ flex: 1, paddingRight: 20 }}>
        {kicker ? (
          <div style={{ fontFamily: SANS, fontSize: 26, letterSpacing: 6, color: ACCENT, textTransform: "uppercase", marginBottom: 26, display: "flex", alignItems: "center", gap: 16 }}>
            <span style={{ width: 40, height: 3, background: ACCENT }} />
            {kicker}
          </div>
        ) : null}
        <div style={{ fontFamily: SERIF, fontWeight: 700, fontSize: 92, lineHeight: 1.02, color: INK, letterSpacing: -1.5, opacity: a.p, transform: `translateY(${a.y}px)` }}>{title}</div>
        {caption ? <div style={{ fontFamily: SANS, fontSize: 34, lineHeight: 1.35, color: MUTED, marginTop: 34, maxWidth: 720, opacity: a.p }}>{caption}</div> : null}
      </div>
      <div style={{ width: 760, height: 760, display: "flex", alignItems: "center", justifyContent: "center", opacity: interpolate(frame, [0, 10], [0, 1], clamp) }}>
        <Motif kind={String(data.motif ?? "ball")} frame={frame} />
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* 3. Portrait card                                                    */
/* ------------------------------------------------------------------ */

const PortraitCard: FC<{ data: Record<string, unknown>; durationInFrames: number }> = ({ data, durationInFrames }) => {
  const frame = useCurrentFrame();
  const person = String(data.person ?? "");
  const caption = data.caption ? String(data.caption) : "";
  const kicker = data.kicker ? String(data.kicker) : "THE SUBJECT";
  const credit = data.credit ? String(data.credit) : "";
  const imageFile = String(data.imageFile ?? "");
  const zoom = interpolate(frame, [0, durationInFrames], [1.05, 1.14], clamp);
  const panX = interpolate(frame, [0, durationInFrames], [0, -28], clamp);
  const slide = interpolate(frame, [0, 18], [60, 0], { ...clamp, easing: easeOut });
  const nameLines = person.split(/\s+/);
  return (
    <AbsoluteFill style={{ flexDirection: "row", alignItems: "center", padding: "90px 100px 90px 120px", gap: 72 }}>
      <div style={{ flex: 1 }}>
        <div style={{ fontFamily: SANS, fontSize: 26, letterSpacing: 6, color: ACCENT, textTransform: "uppercase", marginBottom: 28, display: "flex", alignItems: "center", gap: 16 }}>
          <span style={{ width: 40, height: 3, background: ACCENT }} />
          {kicker}
        </div>
        <div style={{ fontFamily: SERIF, fontWeight: 700, fontSize: person.length > 16 ? 108 : 128, lineHeight: 0.98, color: INK, letterSpacing: -2 }}>{nameLines.slice(0, 3).join(" ")}</div>
        <div style={{ height: 4, width: 180, background: ACCENT, margin: "38px 0 34px" }} />
        {caption ? <div style={{ fontFamily: SANS, fontSize: 36, lineHeight: 1.38, color: MUTED, maxWidth: 660 }}>{caption}</div> : null}
        {credit ? <div style={{ fontFamily: SANS, fontSize: 19, letterSpacing: 1, color: "rgba(154,167,157,0.65)", marginTop: 40, maxWidth: 640 }}>Photo: {credit}</div> : null}
      </div>
      <div
        style={{
          width: 980,
          height: 880,
          borderRadius: 20,
          overflow: "hidden",
          position: "relative",
          border: "2px solid rgba(244,240,230,0.16)",
          boxShadow: "0 40px 120px rgba(0,0,0,0.55)",
          transform: `translateX(${slide}px)`,
          background: "#0B1712",
        }}
      >
        {imageFile ? (
          <Img
            src={staticFile(imageFile)}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              objectPosition: "50% 32%",
              transform: `scale(${zoom}) translateX(${panX}px)`,
              filter: "grayscale(1) contrast(1.12) brightness(0.92)",
            }}
          />
        ) : null}
        <AbsoluteFill style={{ background: "linear-gradient(180deg, rgba(11,23,18,0.25) 0%, rgba(11,23,18,0.05) 40%, rgba(11,23,18,0.88) 100%)" }} />
        <AbsoluteFill style={{ background: "linear-gradient(120deg, rgba(232,197,71,0.16), rgba(16,48,32,0.25))", mixBlendMode: "overlay" }} />
        <div style={{ position: "absolute", left: 34, bottom: 30, display: "flex", alignItems: "center", gap: 14 }}>
          <span style={{ width: 14, height: 14, background: ACCENT, borderRadius: 99 }} />
          <span style={{ fontFamily: SANS, fontSize: 22, letterSpacing: 4, color: INK, textTransform: "uppercase" }}>{String(data.tag ?? "FOOTBALL PLAYS")}</span>
        </div>
        <div style={{ position: "absolute", right: -2, top: -2, width: 110, height: 110, borderTop: `4px solid ${ACCENT}`, borderRight: `4px solid ${ACCENT}`, borderRadius: "0 20px 0 0" }} />
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* 4. Tactic board                                                     */
/* ------------------------------------------------------------------ */

type BoardMarker = { x: number; y: number; label?: string; team?: string; highlight?: boolean };
type BoardArrow = { x1: number; y1: number; x2: number; y2: number; curve?: number };

const TacticBoard: FC<{ data: Record<string, unknown>; durationInFrames: number }> = ({ data, durationInFrames }) => {
  const frame = useCurrentFrame();
  const caption = data.caption ? String(data.caption) : "";
  const kicker = data.kicker ? String(data.kicker) : "TACTICS";
  const note = data.note ? String(data.note) : "";
  const markers = (Array.isArray(data.markers) ? data.markers : []) as BoardMarker[];
  const arrows = (Array.isArray(data.arrows) ? data.arrows : []) as BoardArrow[];
  const pitchW = 1020;
  const pitchH = 680;
  const arrowDraw = (index: number) => interpolate(frame, [18 + index * 10, 48 + index * 10], [0, 1], { ...clamp, easing: easeOut });
  const a = appear(frame, 2, 16);
  return (
    <AbsoluteFill style={{ flexDirection: "row", alignItems: "center", padding: "120px 96px 90px 120px", gap: 64 }}>
      <div style={{ width: 600 }}>
        <div style={{ fontFamily: SANS, fontSize: 26, letterSpacing: 6, color: ACCENT, textTransform: "uppercase", marginBottom: 26, display: "flex", alignItems: "center", gap: 16 }}>
          <span style={{ width: 40, height: 3, background: ACCENT }} />
          {kicker}
        </div>
        <div style={{ fontFamily: SERIF, fontWeight: 700, fontSize: caption.length > 44 ? 70 : 88, lineHeight: 1.03, color: INK, letterSpacing: -1.5, opacity: a.p, transform: `translateY(${a.y}px)` }}>{caption}</div>
        {note ? <div style={{ fontFamily: SANS, fontSize: 32, lineHeight: 1.36, color: MUTED, marginTop: 32 }}>{note}</div> : null}
        {typeof data.home === "string" ? (
          <div style={{ marginTop: 40, fontFamily: SANS, fontSize: 26, letterSpacing: 2, color: INK, display: "flex", alignItems: "center", gap: 14 }}>
            <span style={{ width: 22, height: 22, borderRadius: 99, background: ACCENT }} />
            {String(data.home)}
            {typeof data.formation === "string" ? <span style={{ color: MUTED, marginLeft: 10 }}>{String(data.formation)}</span> : null}
          </div>
        ) : null}
      </div>
      <div style={{ width: pitchW, height: pitchH, borderRadius: 18, overflow: "hidden", position: "relative", boxShadow: "0 30px 90px rgba(0,0,0,0.5)", border: "2px solid rgba(244,240,230,0.14)", transform: `translateX(${(1 - a.p) * 40}px)` }}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" width={pitchW} height={pitchH} style={{ position: "absolute", inset: 0 }}>
          <defs>
            <linearGradient id="turf" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#16452C" />
              <stop offset="100%" stopColor="#0C2A1B" />
            </linearGradient>
          </defs>
          <rect x="0" y="0" width="100" height="100" fill="url(#turf)" />
          {Array.from({ length: 10 }).map((_, i) => (
            <rect key={i} x={i * 10} y="0" width="10" height="100" fill={i % 2 === 0 ? "rgba(255,255,255,0.035)" : "rgba(0,0,0,0.06)"} />
          ))}
          <g fill="none" stroke="rgba(244,240,230,0.62)" strokeWidth="0.5">
            <rect x="4" y="6" width="92" height="88" />
            <line x1="50" y1="6" x2="50" y2="94" />
            <circle cx="50" cy="50" r="11" />
            <circle cx="50" cy="50" r="1" fill="rgba(244,240,230,0.62)" />
            <rect x="4" y="27" width="14" height="46" />
            <rect x="82" y="27" width="14" height="46" />
            <rect x="4" y="38" width="5" height="24" />
            <rect x="91" y="38" width="5" height="24" />
          </g>
          {arrows.map((arrow, i) => {
            const p = arrowDraw(i);
            const mx = (arrow.x1 + arrow.x2) / 2;
            const my = (arrow.y1 + arrow.y2) / 2 - (arrow.curve ?? 10);
            const d = `M ${arrow.x1} ${arrow.y1} Q ${mx} ${my} ${arrow.x2} ${arrow.y2}`;
            return <path key={i} d={d} fill="none" stroke={ACCENT} strokeWidth="1.1" strokeLinecap="round" strokeDasharray="220" strokeDashoffset={220 * (1 - p)} opacity="0.95" />;
          })}
          {arrows.map((arrow, i) => {
            const p = arrowDraw(i);
            if (p < 0.96) return null;
            const mx = (arrow.x1 + arrow.x2) / 2;
            const my = (arrow.y1 + arrow.y2) / 2 - (arrow.curve ?? 10);
            const ang = Math.atan2(arrow.y2 - my, arrow.x2 - mx);
            const size = 3.2;
            const x = arrow.x2;
            const y = arrow.y2;
            const pts = [
              [x, y],
              [x - size * Math.cos(ang - 0.45), y - size * Math.sin(ang - 0.45)],
              [x - size * Math.cos(ang + 0.45), y - size * Math.sin(ang + 0.45)],
            ];
            return <polygon key={`head${i}`} points={pts.map((pt) => pt.join(",")).join(" ")} fill={ACCENT} />;
          })}
        </svg>
        {markers.map((m, i) => {
          const s = spring({ frame: frame - 10 - i * 3, fps: 30, config: { damping: 14, stiffness: 140 } });
          const isAway = m.team === "away";
          const bg = isAway ? "rgba(244,240,230,0.92)" : ACCENT;
          const pulse = m.highlight ? interpolate(frame, [24, durationInFrames], [0.6, 0.15], clamp) : 0;
          return (
            <div
              key={i}
              style={{
                position: "absolute",
                left: `${m.x}%`,
                top: `${m.y}%`,
                transform: `translate(-50%, -50%) scale(${s})`,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {m.highlight ? <span style={{ position: "absolute", width: 92, height: 92, borderRadius: 99, border: `3px solid ${ACCENT}`, opacity: pulse }} /> : null}
              <span
                style={{
                  minWidth: 46,
                  height: 46,
                  padding: "0 8px",
                  borderRadius: 99,
                  background: bg,
                  color: "#0B1712",
                  fontFamily: SANS,
                  fontWeight: 700,
                  fontSize: 19,
                  letterSpacing: 0.5,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  boxShadow: "0 6px 16px rgba(0,0,0,0.45)",
                }}
              >
                {m.label ?? ""}
              </span>
            </div>
          );
        })}
        <div style={{ position: "absolute", left: 24, bottom: 16, fontFamily: SANS, fontSize: 18, letterSpacing: 4, color: "rgba(244,240,230,0.6)", textTransform: "uppercase" }}>{String(data.home ?? "")}</div>
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* 5. Map animation                                                    */
/* ------------------------------------------------------------------ */

type MapPoint = { name: string; x: number; y: number };
type MapRoute = { from: number; to: number; label?: string };

const MapAnimation: FC<{ data: Record<string, unknown>; durationInFrames: number }> = ({ data }) => {
  const frame = useCurrentFrame();
  const points = (Array.isArray(data.points) ? data.points : []) as MapPoint[];
  const routes = (Array.isArray(data.routes) ? data.routes : []) as MapRoute[];
  const caption = data.caption ? String(data.caption) : "";
  const kicker = data.kicker ? String(data.kicker) : "THE MAP";
  const note = data.note ? String(data.note) : "";
  const a = appear(frame, 2, 16);
  const W = 1000;
  const H = 760;
  const px = (p: MapPoint) => ({ x: 80 + (p.x / 100) * (W - 160), y: 70 + (p.y / 100) * (H - 140) });
  const routeProgress = (i: number) => interpolate(frame, [22 + i * 14, 64 + i * 14], [0, 1], { ...clamp, easing: easeOut });
  const dots: { x: number; y: number; o: number }[] = [];
  for (let gy = 0; gy < 15; gy += 1) {
    for (let gx = 0; gx < 20; gx += 1) {
      dots.push({ x: 40 + gx * 48 + (gy % 2) * 24, y: 44 + gy * 48, o: 0.08 + 0.07 * Math.abs(Math.sin(gx * 0.7 + gy * 0.9)) });
    }
  }
  return (
    <AbsoluteFill style={{ flexDirection: "row", alignItems: "center", padding: "120px 90px 90px 120px", gap: 56 }}>
      <div style={{ width: 620 }}>
        <div style={{ fontFamily: SANS, fontSize: 26, letterSpacing: 6, color: ACCENT, textTransform: "uppercase", marginBottom: 26, display: "flex", alignItems: "center", gap: 16 }}>
          <span style={{ width: 40, height: 3, background: ACCENT }} />
          {kicker}
        </div>
        <div style={{ fontFamily: SERIF, fontWeight: 700, fontSize: caption.length > 42 ? 74 : 92, lineHeight: 1.03, color: INK, letterSpacing: -1.5, opacity: a.p, transform: `translateY(${a.y}px)` }}>{caption}</div>
        {note ? <div style={{ fontFamily: SANS, fontSize: 34, lineHeight: 1.38, color: MUTED, marginTop: 32 }}>{note}</div> : null}
      </div>
      <div style={{ width: W, height: H, position: "relative" }}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H}>
          <rect x="0" y="0" width={W} height={H} rx="20" fill="#0B1A13" stroke="rgba(244,240,230,0.12)" strokeWidth="2" />
          {dots.map((d, i) => (
            <circle key={i} cx={d.x} cy={d.y} r="2.4" fill={INK} opacity={d.o} />
          ))}
          {routes.map((r, i) => {
            const from = points[r.from];
            const to = points[r.to];
            if (!from || !to) return null;
            const p1 = px(from);
            const p2 = px(to);
            const mx = (p1.x + p2.x) / 2;
            const my = (p1.y + p2.y) / 2 - 110;
            const p = routeProgress(i);
            const q = (t: number) => ({
              x: (1 - t) * (1 - t) * p1.x + 2 * (1 - t) * t * mx + t * t * p2.x,
              y: (1 - t) * (1 - t) * p1.y + 2 * (1 - t) * t * my + t * t * p2.y,
            });
            const head = q(p);
            return (
              <g key={i}>
                <path d={`M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`} fill="none" stroke={ACCENT} strokeWidth="3.5" strokeLinecap="round" strokeDasharray="1400" strokeDashoffset={1400 * (1 - p)} opacity="0.9" />
                {p > 0.02 && p < 0.995 ? <circle cx={head.x} cy={head.y} r="9" fill={ACCENT} /> : null}
              </g>
            );
          })}
        </svg>
        {points.map((p, i) => {
          const pos = px(p);
          const s = spring({ frame: frame - 6 - i * 5, fps: 30, config: { damping: 14, stiffness: 140 } });
          const isDest = routes.some((r) => r.to === i);
          const pulse = isDest ? (frame % 45) / 45 : 0;
          return (
            <div key={i} style={{ position: "absolute", left: pos.x, top: pos.y, transform: `translate(-50%, -50%) scale(${s})` }}>
              {isDest ? <span style={{ position: "absolute", left: "50%", top: "50%", width: 34 + pulse * 46, height: 34 + pulse * 46, transform: "translate(-50%, -50%)", borderRadius: 99, border: `2px solid ${ACCENT}`, opacity: 1 - pulse }} /> : null}
              <span style={{ display: "block", width: 18, height: 18, borderRadius: 99, background: i === 0 ? ACCENT : INK, border: i === 0 ? "none" : `3px solid ${ACCENT}`, boxSizing: "border-box" }} />
              <div
                style={{
                  position: "absolute",
                  left: "50%",
                  top: 22,
                  transform: "translateX(-50%)",
                  whiteSpace: "nowrap",
                  fontFamily: SANS,
                  fontSize: 22,
                  letterSpacing: 3,
                  textTransform: "uppercase",
                  color: INK,
                  background: "rgba(8,18,13,0.88)",
                  border: "1px solid rgba(244,240,230,0.18)",
                  borderRadius: 8,
                  padding: "8px 14px",
                }}
              >
                {p.name}
              </div>
            </div>
          );
        })}
        <div style={{ position: "absolute", right: 22, bottom: 16, fontFamily: SANS, fontSize: 18, letterSpacing: 3, color: "rgba(154,167,157,0.65)", textTransform: "uppercase" }}>{String(data.footnote ?? "ROUTE MAP • NOT TO SCALE")}</div>
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* 6. Timeline                                                         */
/* ------------------------------------------------------------------ */

type TimelineEvent = { date: string; label: string };

const Timeline: FC<{ data: Record<string, unknown>; durationInFrames: number }> = ({ data }) => {
  const frame = useCurrentFrame();
  const events = (Array.isArray(data.events) ? data.events : []) as TimelineEvent[];
  const kicker = data.kicker ? String(data.kicker) : "THE TIMELINE";
  const lineP = interpolate(frame, [4, 30], [0, 1], { ...clamp, easing: easeOut });
  const left = 170;
  const right = 1750;
  const y = 690;
  const step = events.length > 1 ? (right - left) / (events.length - 1) : 0;
  return (
    <AbsoluteFill>
      <div style={{ position: "absolute", left: 130, top: 118, fontFamily: SANS, fontSize: 26, letterSpacing: 6, color: ACCENT, textTransform: "uppercase", display: "flex", alignItems: "center", gap: 16 }}>
        <span style={{ width: 40, height: 3, background: ACCENT }} />
        {kicker}
      </div>
      {typeof data.caption === "string" ? (
        <div style={{ position: "absolute", left: 130, top: 168, fontFamily: SERIF, fontWeight: 700, fontSize: 56, color: INK, letterSpacing: -1, maxWidth: 1660 }}>{data.caption}</div>
      ) : null}
      <div style={{ position: "absolute", left, top: y, width: (right - left) * lineP, height: 3, background: "rgba(244,240,230,0.35)" }} />
      {events.map((ev, i) => {
        const x = left + i * step;
        const a = appear(frame, 16 + i * 9, 14);
        return (
          <div key={i} style={{ position: "absolute", left: x, top: y, transform: "translate(-50%, -50%)", opacity: a.p }}>
            <div style={{ position: "absolute", left: 50, top: 0, transform: "translate(-50%, -50%)", width: 26, height: 26, borderRadius: 99, background: "#0B1712", border: `4px solid ${ACCENT}`, boxSizing: "border-box" }} />
            <div style={{ position: "absolute", left: 0, top: -270, width: 300, transform: `translateX(-50%) translateY(${a.y}px)` }}>
              <div style={{ fontFamily: SERIF, fontWeight: 700, fontSize: 58, color: i === events.length - 1 ? ACCENT : INK, letterSpacing: -1, whiteSpace: "nowrap", textAlign: "center" }}>{ev.date}</div>
              <div style={{ height: 2, width: 56, background: "rgba(244,240,230,0.3)", margin: "12px auto 14px" }} />
              <div style={{ fontFamily: SANS, fontSize: 28, lineHeight: 1.25, color: MUTED, textAlign: "center" }}>{ev.label}</div>
            </div>
          </div>
        );
      })}
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* 7. Scoreboard card                                                  */
/* ------------------------------------------------------------------ */

const ScoreboardCard: FC<{ data: Record<string, unknown>; durationInFrames: number }> = ({ data }) => {
  const frame = useCurrentFrame();
  const s = spring({ frame: frame - 2, fps: 30, config: { damping: 16, stiffness: 120 } });
  const caption = data.caption ? String(data.caption) : "";
  return (
    <AbsoluteFill style={{ alignItems: "center", justifyContent: "center", padding: "0 120px" }}>
      <div
        style={{
          width: 1440,
          borderRadius: 26,
          background: "linear-gradient(160deg, #14291E 0%, #0D1D16 100%)",
          border: "2px solid rgba(244,240,230,0.14)",
          boxShadow: "0 40px 120px rgba(0,0,0,0.55)",
          padding: "58px 80px 50px",
          transform: `translateY(${(1 - s) * 46}px) scale(${0.94 + 0.06 * s})`,
          opacity: s,
        }}
      >
        <div style={{ height: 3, width: 140, background: ACCENT, marginBottom: 36 }} />
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 40 }}>
          <div style={{ flex: 1, fontFamily: SANS, fontSize: 50, fontWeight: 700, letterSpacing: 1, color: INK, textAlign: "right" }}>{String(data.home ?? "")}</div>
          <div style={{ fontFamily: SERIF, fontWeight: 700, fontSize: 190, color: ACCENT, lineHeight: 1, letterSpacing: -4, whiteSpace: "nowrap" }}>{String(data.score ?? "")}</div>
          <div style={{ flex: 1, fontFamily: SANS, fontSize: 50, fontWeight: 700, letterSpacing: 1, color: INK, textAlign: "left" }}>{String(data.away ?? "")}</div>
        </div>
        <div style={{ marginTop: 26, fontFamily: SANS, fontSize: 28, letterSpacing: 5, textTransform: "uppercase", color: MUTED, textAlign: "center" }}>
          {[data.competition, data.date].filter(Boolean).map(String).join("  •  ")}
        </div>
        {caption ? <div style={{ marginTop: 38, textAlign: "center", fontFamily: SANS, fontSize: 36, color: INK, opacity: 0.9 }}>{caption}</div> : null}
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* 8. Split comparison                                                 */
/* ------------------------------------------------------------------ */

type SplitSide = { label?: string; value?: string; note?: string };

const SplitComparison: FC<{ data: Record<string, unknown>; durationInFrames: number }> = ({ data }) => {
  const frame = useCurrentFrame();
  const left = (data.left ?? {}) as SplitSide;
  const right = (data.right ?? {}) as SplitSide;
  const caption = data.caption ? String(data.caption) : "";
  const kicker = data.kicker ? String(data.kicker) : "THE COMPARISON";
  const l = interpolate(frame, [2, 20], [0, 1], { ...clamp, easing: easeOut });
  const r = interpolate(frame, [8, 26], [0, 1], { ...clamp, easing: easeOut });
  const panel = (side: SplitSide, color: string, p: number, dir: number, accent: string): ReactNode => (
    <div
      style={{
        flex: 1,
        height: 640,
        borderRadius: 22,
        background: "linear-gradient(165deg, #152B20 0%, #0D1D16 100%)",
        border: "2px solid rgba(244,240,230,0.13)",
        padding: "52px 54px",
        transform: `translateX(${(1 - p) * 70 * dir}px)`,
        opacity: p,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
      }}
    >
      <div style={{ fontFamily: SANS, fontSize: 30, letterSpacing: 5, textTransform: "uppercase", color: accent }}>{side.label ?? ""}</div>
      <div style={{ fontFamily: SERIF, fontWeight: 700, fontSize: String(side.value ?? "").length > 10 ? 96 : 150, lineHeight: 1, color, letterSpacing: -3 }}>{side.value ?? ""}</div>
      <div style={{ fontFamily: SANS, fontSize: 36, lineHeight: 1.35, color: MUTED }}>{side.note ?? ""}</div>
    </div>
  );
  return (
    <AbsoluteFill style={{ justifyContent: "center", padding: "0 110px" }}>
      <div style={{ fontFamily: SANS, fontSize: 26, letterSpacing: 6, color: ACCENT, textTransform: "uppercase", marginBottom: 22, display: "flex", alignItems: "center", gap: 16 }}>
        <span style={{ width: 40, height: 3, background: ACCENT }} />
        {kicker}
      </div>
      <div style={{ fontFamily: SERIF, fontWeight: 700, fontSize: caption.length > 48 ? 64 : 84, color: INK, letterSpacing: -1.5, marginBottom: 40 }}>{caption}</div>
      <div style={{ display: "flex", alignItems: "center", gap: 46 }}>
        {panel(left, INK, l, -1, ACCENT)}
        <div
          style={{
            width: 110,
            height: 110,
            borderRadius: 99,
            border: `3px solid ${ACCENT}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: SERIF,
            fontWeight: 700,
            fontSize: 42,
            color: ACCENT,
            background: "#0B1712",
            flexShrink: 0,
            transform: `scale(${interpolate(frame, [12, 26], [0.6, 1], { ...clamp, easing: easeOut })})`,
          }}
        >
          {String(data.vs ?? "VS")}
        </div>
        {panel(right, INK, r, 1, GOOD)}
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* Scene router + persistent frame                                     */
/* ------------------------------------------------------------------ */

function SceneVisual({ scene }: { scene: FootballScene }) {
  const d = scene.durationInFrames;
  const data = scene.data ?? {};
  switch (scene.visualType) {
    case "kinetic_typography":
      return <KineticTypography data={data} durationInFrames={d} />;
    case "illustration_plate":
      return <IllustrationPlate data={data} durationInFrames={d} />;
    case "portrait_card":
      return <PortraitCard data={data} durationInFrames={d} />;
    case "tactic_board":
      return <TacticBoard data={data} durationInFrames={d} />;
    case "map_animation":
      return <MapAnimation data={data} durationInFrames={d} />;
    case "timeline":
      return <Timeline data={data} durationInFrames={d} />;
    case "scoreboard_card":
      return <ScoreboardCard data={data} durationInFrames={d} />;
    case "split_comparison":
      return <SplitComparison data={data} durationInFrames={d} />;
    default:
      return <KineticTypography data={{ lines: [String(data.text ?? "")] }} durationInFrames={d} />;
  }
}

export const FootballStory: FC<FootballStoryProps> = ({ scenes, totalFrames }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const total = Math.max(1, totalFrames || durationInFrames);
  const ordered = [...scenes].sort((a, b) => a.startFrame - b.startFrame);
  const active = ordered.find((s) => frame >= s.startFrame && frame < s.startFrame + s.durationInFrames) ?? ordered[ordered.length - 1];
  const sceneIndex = active ? ordered.indexOf(active) : 0;
  const progress = interpolate(frame, [0, total], [0, 1], clamp);
  const chapterOpacity = active ? interpolate(frame - active.startFrame, [0, 10], [0, 1], clamp) : 0;
  return (
    <AbsoluteFill style={{ backgroundColor: "#070F0B", fontFamily: SANS, color: INK }}>
      <AbsoluteFill style={{ background: "radial-gradient(120% 95% at 50% 18%, #173521 0%, #0C1B14 52%, #070F0B 100%)" }} />
      <AbsoluteFill
        style={{
          backgroundImage:
            "linear-gradient(rgba(244,240,230,0.028) 1px, transparent 1px), linear-gradient(90deg, rgba(244,240,230,0.028) 1px, transparent 1px)",
          backgroundSize: "96px 96px",
        }}
      />
      {ordered.map((scene, index) => (
        <Sequence key={scene.id ?? index} from={scene.startFrame} durationInFrames={scene.durationInFrames}>
          <SceneShell durationInFrames={scene.durationInFrames} index={index}>
            <SceneVisual scene={scene} />
          </SceneShell>
        </Sequence>
      ))}
      {/* Vignette + top/bottom shade */}
      <AbsoluteFill style={{ background: "radial-gradient(120% 100% at 50% 45%, transparent 52%, rgba(4,9,6,0.62) 100%)", pointerEvents: "none" }} />
      <AbsoluteFill style={{ background: "linear-gradient(180deg, rgba(5,11,7,0.72) 0%, transparent 16%, transparent 86%, rgba(5,11,7,0.8) 100%)", pointerEvents: "none" }} />
      {/* Header */}
      <div style={{ position: "absolute", left: 72, top: 48, display: "flex", alignItems: "center", gap: 18, opacity: chapterOpacity }}>
        <span style={{ fontFamily: SANS, fontSize: 24, fontWeight: 700, letterSpacing: 3, color: ACCENT }}>{String(sceneIndex + 1).padStart(2, "0")}</span>
        <span style={{ width: 44, height: 2, background: "rgba(244,240,230,0.35)" }} />
        <span style={{ fontFamily: SANS, fontSize: 24, letterSpacing: 5, textTransform: "uppercase", color: "rgba(244,240,230,0.86)" }}>{active?.chapter ?? ""}</span>
      </div>
      <div style={{ position: "absolute", right: 72, top: 48, display: "flex", alignItems: "center", gap: 14 }}>
        <span style={{ width: 12, height: 12, borderRadius: 99, background: ACCENT }} />
        <span style={{ fontFamily: SANS, fontSize: 22, fontWeight: 700, letterSpacing: 6, color: "rgba(244,240,230,0.8)" }}>FOOTBALL PLAYS</span>
      </div>
      {/* Progress */}
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 4, background: "rgba(244,240,230,0.1)" }}>
        <div style={{ width: `${progress * 100}%`, height: "100%", background: ACCENT }} />
      </div>
    </AbsoluteFill>
  );
};

/* ------------------------------------------------------------------ */
/* Composition registration data                                       */
/* ------------------------------------------------------------------ */

export const FOOTBALL_DEFAULT_PROPS: FootballStoryProps = {
  totalFrames: 150,
  slug: "demo",
  title: "Football Plays demo",
  scenes: [
    {
      id: 1,
      chapter: "Cold open",
      startFrame: 0,
      durationInFrames: 150,
      visualType: "kinetic_typography",
      data: { kicker: "FOOTBALL PLAYS", lines: ["A new story.", "Every week."], value: "" },
    },
  ],
};

export const FootballStoryComposition: FC = () => (
  <Composition
    id="FootballStory"
    component={FootballStory}
    width={1920}
    height={1080}
    fps={30}
    durationInFrames={150}
    defaultProps={FOOTBALL_DEFAULT_PROPS}
    calculateMetadata={({ props }) => ({ durationInFrames: Math.max(1, Number(props.totalFrames) || 150), fps: 30 })}
  />
);
