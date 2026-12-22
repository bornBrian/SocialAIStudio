/** @jsxImportSource @revideo/2d/lib */
import {Circle, Img, Line, Node, Path, Rect, Txt, makeScene2D} from '@revideo/2d';
import {all, chain, createRef, easeInCubic, easeOutCubic, linear, useTime, waitFor} from '@revideo/core';
import story from '../story.json';

const PALETTES: Record<string, {bg: string; ink: string; accent: string; paper: string}> = {
  pink: {bg: '#F04F7E', ink: '#141414', accent: '#FFD23F', paper: '#FFF4E4'},
  blue: {bg: '#1F4FD8', ink: '#141414', accent: '#FFD23F', paper: '#FFF4E4'},
  yellow: {bg: '#FFD23F', ink: '#161616', accent: '#F04F7E', paper: '#FFF9EE'},
  red: {bg: '#E63B3B', ink: '#141414', accent: '#FFD23F', paper: '#FFF4E4'},
  teal: {bg: '#0D8F8A', ink: '#0D0D0D', accent: '#FFD23F', paper: '#FFF4E4'},
  cream: {bg: '#FFF1DC', ink: '#161616', accent: '#E63B3B', paper: '#161616'},
  navy: {bg: '#101C3D', ink: '#FFF4E4', accent: '#FFD23F', paper: '#FFF4E4'},
};

const DISPLAY = 'Anton';
const SANS = 'Barlow Condensed';
const ASSET_BASE = (story as any).assetBase as string;

type Headline = {source: string; text: string};
type Value = {value: string; label: string};
type Marker = {x: number; y: number; label: string; team?: string; highlight?: boolean};
type Arrow = {x1: number; y1: number; x2: number; y2: number; curve?: number};

type SceneData = {
  id: number;
  start: number;
  duration: number;
  layout: string;
  palette: string;
  kicker?: string;
  lines?: string[];
  word?: string;
  caption?: string;
  badge?: string;
  values?: Value[];
  note?: string;
  photoSrc?: string;
  photo2Src?: string;
  photoCaption?: string;
  photo2Caption?: string;
  headlines?: Headline[];
  markers?: Marker[];
  arrows?: Arrow[];
  boardLabel?: string;
  question?: string;
  cta?: string;
  tag?: string;
};

const scenes = (story as any).scenes as SceneData[];

function displaySize(lines: string[], maxWidth: number, maxSize = 250, minSize = 72): number {
  const longest = Math.max(1, ...lines.map((l) => l.length));
  return Math.max(minSize, Math.min(maxSize, Math.floor(maxWidth / (longest * 0.5))));
}

function bodySize(lines: string[], maxWidth: number, maxSize = 54, minSize = 30): number {
  const longest = Math.max(1, ...lines.map((l) => l.length));
  return Math.max(minSize, Math.min(maxSize, Math.floor(maxWidth / (longest * 0.44))));
}

function Chip(props: {ref?: any; text: string; bg: string; fg: string; x?: number; y?: number; size?: number}) {
  const size = props.size ?? 30;
  return (
    <Rect ref={props.ref} layout padding={[10, 24]} fill={props.bg} radius={4} x={props.x ?? 0} y={props.y ?? 0}>
      <Txt text={props.text} fontFamily={SANS} fontWeight={700} fontSize={size} fill={props.fg} letterSpacing={3} />
    </Rect>
  );
}

function PaletteBg(props: {p: {bg: string; ink: string; accent: string; paper: string}; light?: boolean}) {
  return (
    <>
      <Rect width={1920} height={1080} fill={props.p.bg} />
      <Rect width={980} height={980} radius={490} fill={props.p.accent} opacity={0.16} x={780} y={-420} />
    </>
  );
}

const Ease = easeOutCubic;

function chipFg(s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}): string {
  return s.palette === 'navy' || s.palette === 'cream' ? p.bg : p.paper;
}

function* holdAndExit(stage: Node, s: SceneData, sceneStart: number) {
  const elapsed = useTime() - sceneStart;
  const hold = Math.max(0.04, s.duration - elapsed - 0.3);
  yield* waitFor(hold);
  yield* stage.opacity(0, 0.26, easeInCubic);
  yield* waitFor(0.04);
}

function* titleCard(stage: Node, s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}, sceneStart: number) {
  const lines = s.lines ?? [];
  const size = displaySize(lines, 1560, 230, 84);
  const chips = createRef<Rect>();
  const wordRefs = lines.map(() => createRef<Txt>());
  const bar = createRef<Rect>();
  const bigRef = createRef<Txt>();
  const words = s.word ? createRef<Txt>() : null;

  stage.add(<Chip ref={chips} text={s.kicker ?? 'FOOTBALL PLAYS'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  lines.forEach((line, i) => {
    stage.add(
      <Txt
        ref={wordRefs[i]}
        text={line}
        fontFamily={DISPLAY}
        fontSize={size}
        fill={i === lines.length - 1 && lines.length > 1 ? p.accent : p.paper}
        x={0}
        y={-190 + i * (size * 1.08)}
        opacity={0}
        scale={0.82}
        letterSpacing={1}
      />,
    );
  });
  const barY = -190 + lines.length * (size * 1.08) - size * 0.25;
  stage.add(<Rect ref={bar} width={0} height={18} fill={p.accent} x={0} y={barY} />);
  if (s.caption) {
    stage.add(<Txt text={s.caption} fontFamily={SANS} fontWeight={600} fontSize={42} fill={p.paper} x={0} y={barY + 90} textAlign={'center'} width={1500} textWrap={true} opacity={0.95} />);
  }
  if (words) {
    stage.add(<Txt ref={words} text={s.word ?? ''} fontFamily={DISPLAY} fontSize={size * 1.9} fill={p.ink} x={640} y={330} opacity={0.14} rotation={-4} />);
  }
  if (s.badge) {
    stage.add(
      <Rect ref={bigRef} layout={false} width={280} height={110} radius={8} fill={p.accent} x={640} y={-360} rotation={6}>
        <Txt text={s.badge} fontFamily={DISPLAY} fontSize={60} fill={'#141414'} x={0} y={0} />
      </Rect>,
    );
  }

  yield* all(chain(waitFor(0.05), chips().x(-680, 0.4, Ease)), ...wordRefs.map((ref, i) => chain(waitFor(0.12 + i * 0.14), all(ref().opacity(1, 0.22, Ease), ref().scale(1, 0.42, Ease)))), bar().width(340, 0.5, Ease));
  yield* holdAndExit(stage, s, sceneStart);
}

function* photoFull(stage: Node, s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}, sceneStart: number) {
  const photo = createRef<Img>();
  const dots = createRef<Img>();
  const word = createRef<Txt>();
  const chip = createRef<Rect>();
  const cap = createRef<Txt>();
  stage.add(<Img ref={photo} src={s.photoSrc ?? ''} width={1920} height={1080} opacity={0} />);
  stage.add(<Img ref={dots} src={`${ASSET_BASE}/dots-fade-bottom.png`} width={1920} height={1080} opacity={0.55} x={0} y={0} />);
  stage.add(<Rect width={1920} height={320} fill={p.ink} opacity={0.72} y={380} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'FOOTBALL PLAYS'} bg={p.accent} fg={'#141414'} x={-690} y={-430} size={30} />);
  const wordText = s.word ?? s.lines?.[0] ?? '';
  const wSize = displaySize([wordText], 1600, 290, 100);
  stage.add(<Txt ref={word} text={wordText} fontFamily={DISPLAY} fontSize={wSize} fill={p.paper} x={0} y={330} opacity={0} scale={0.7} />);
  if (s.caption) {
    stage.add(<Txt ref={cap} text={s.caption} fontFamily={SANS} fontWeight={600} fontSize={34} fill={p.paper} x={0} y={472} opacity={0.92} textAlign={'center'} width={1700} textWrap={true} />);
  }
  photo().scale(1.14);
  photo().x(30);
  photo().x(0, s.duration, linear);
  photo().scale(1.04, s.duration, linear);
  dots().x(60, s.duration, linear);
  yield* all(photo().opacity(1, 0.45, Ease), chain(waitFor(0.12), chip().opacity(1, 0.3)), chain(waitFor(0.2), all(word().opacity(1, 0.3, Ease), word().scale(1, 0.55, Ease))));
  yield* holdAndExit(stage, s, sceneStart);
}

function* photoRight(stage: Node, s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}, sceneStart: number) {
  const photo = createRef<Img>();
  const shadow = createRef<Rect>();
  const frame = createRef<Rect>();
  const chip = createRef<Rect>();
  const lines = s.lines ?? [];
  const lineRefs = lines.map(() => createRef<Txt>());
  const badge = s.badge ? createRef<Rect>() : null;
  const badgeTxt = s.badge ? createRef<Txt>() : null;
  const cap = s.caption ? createRef<Txt>() : null;
  const tag = s.kicker ? createRef<Rect>() : null;

  stage.add(<PaletteBg p={p} />);
  stage.add(<Img src={`${ASSET_BASE}/dots-fade-left.png`} width={1920} height={1080} opacity={0.35} />);
  stage.add(<Rect ref={shadow} width={900} height={890} radius={22} fill={p.ink} x={-420} y={56} rotation={-2.2} />);
  stage.add(<Rect ref={frame} width={900} height={890} radius={22} fill={p.ink} x={-444} y={26} rotation={-2.2} />);
  stage.add(<Img ref={photo} src={s.photoSrc ?? ''} width={868} height={858} radius={18} x={-444} y={26} rotation={-2.2} opacity={0} />);
  if (tag) stage.add(<Chip ref={tag} text={s.kicker ?? ''} bg={p.accent} fg={'#141414'} x={-444} y={-450} size={30} />);
  const linesSize = displaySize(lines, 800, 190, 74);
  const colX = 500;
  const startY = -170 - ((lines.length - 1) * linesSize * 1.02) / 2;
  lines.forEach((line, i) => {
    stage.add(
      <Txt
        ref={lineRefs[i]}
        text={line}
        fontFamily={DISPLAY}
        fontSize={linesSize}
        fill={i === lines.length - 1 && lines.length > 1 ? p.ink : p.paper}
        x={colX + 80}
        y={startY + i * linesSize * 1.04}
        opacity={0}
        textAlign={'center'}
      />,
    );
  });
  if (s.caption && cap) {
    stage.add(<Txt ref={cap} text={s.caption} fontFamily={SANS} fontWeight={600} fontSize={38} fill={p.paper} x={colX} y={startY + lines.length * linesSize * 1.04 + 90} opacity={0} width={800} textAlign={'center'} textWrap={true} />);
  }
  if (s.badge && badge && badgeTxt) {
    stage.add(
      <Rect ref={badge} layout={false} width={360} height={120} radius={10} fill={p.ink} x={colX} y={380} rotation={-3} scale={0.4} opacity={0}>
        <Txt ref={badgeTxt} text={s.badge} fontFamily={DISPLAY} fontSize={62} fill={p.accent} x={0} y={-2} />
      </Rect>,
    );
  }
  if (tag && tag().opacity(0)) tag().opacity(0);
  photo().scale(0.9);
  yield* all(
    photo().opacity(1, 0.42, Ease),
    photo().scale(1, 0.6, Ease),
    shadow().opacity(1, 0.4),
    frame().opacity(1, 0.4),
    ...lineRefs.map((ref, i) => chain(waitFor(0.2 + i * 0.12), all(ref().opacity(1, 0.22, Ease), ref().x(colX, 0.42, Ease)))),
    ...(cap ? [chain(waitFor(0.5), cap().opacity(1, 0.3))] : []),
    ...(badge ? [chain(waitFor(0.62), all(badge().opacity(1, 0.22), badge().scale(1, 0.4, Ease)))] : []),
  );
  yield* holdAndExit(stage, s, sceneStart);
}

function* headlineWall(stage: Node, s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}, sceneStart: number) {
  const heads = (s.headlines ?? []).slice(0, 3);
  const chip = createRef<Rect>();
  const title = createRef<Txt>();
  const cardRefs = heads.map(() => createRef<Rect>());
  const dots = createRef<Img>();
  stage.add(<Img ref={dots} src={`${ASSET_BASE}/${p.bg === '#FFD23F' || p.bg === '#FFF1DC' ? 'dots-fade-bottom.png' : 'dots-fade-right.png'}`} width={1920} height={1080} opacity={0.45} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE REPORTS'} bg={p.accent} fg={'#141414'} x={-680} y={-430} size={30} />);
  const word = s.word ?? s.lines?.[0] ?? 'THE REPORTS';
  const wSize = displaySize([word], 1640, 190, 80);
  stage.add(<Txt ref={title} text={word} fontFamily={DISPLAY} fontSize={wSize} fill={p.paper} x={-900} y={-290} opacity={0} textAlign={'left'} offsetX={-400} />);
  const lifts = [-3, 2, -2];
  const xs = [-560, 0, 560];
  heads.forEach((head, i) => {
    stage.add(
      <Rect ref={cardRefs[i]} layout={false} width={500} height={560} radius={10} fill={'#FFF4E4'} x={xs[i]} y={110} rotation={lifts[i]} scale={0.6} opacity={0}>
        <Rect width={500} height={20} fill={p.bg} x={0} y={-270} radius={[10, 10, 0, 0]} />
        <Txt text={head.source.toUpperCase()} fontFamily={DISPLAY} fontSize={34} fill={'#141414'} x={0} y={-205} />
        <Txt text={head.text} fontFamily={SANS} fontWeight={700} fontSize={40} fill={'#141414'} x={0} y={10} width={420} textAlign={'center'} textWrap={true} />
        <Rect width={120} height={10} fill={p.accent} x={170} y={225} />
      </Rect>,
    );
  });
  if (s.caption) {
    stage.add(<Txt text={s.caption} fontFamily={SANS} fontWeight={600} fontSize={40} fill={p.paper} x={0} y={450} opacity={0.95} textAlign={'center'} width={1500} textWrap={true} />);
  }
  dots().x(50, s.duration, linear);
  yield* all(
    chain(waitFor(0.05), title().opacity(1, 0.3)),
    title().x(-60, 0.5, Ease),
    chain(waitFor(0.08), chip().opacity(1, 0.3)),
    ...cardRefs.map((ref, i) => chain(waitFor(0.22 + i * 0.14), all(ref().opacity(1, 0.26, Ease), ref().scale(1, 0.46, Ease), ref().y(100, 0.46, Ease)))),
  );
  yield* holdAndExit(stage, s, sceneStart);
}

function* statBurst(stage: Node, s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}, sceneStart: number) {
  const values = s.values ?? [];
  const chip = createRef<Rect>();
  const valRefs = values.map(() => createRef<Txt>());
  const labelRefs = values.map(() => createRef<Txt>());
  const cap = s.caption ? createRef<Txt>() : null;
  const ring = createRef<Rect>();
  stage.add(<Rect ref={ring} width={900} height={900} radius={450} fill={p.accent} opacity={0.18} x={-20} y={40} />);
  stage.add(<Img src={`${ASSET_BASE}/dots-fade-bottom.png`} width={1920} height={1080} opacity={0.4} />);
  if (s.kicker) stage.add(<Chip ref={chip} text={s.kicker} bg={p.ink} fg={chipFg(s, p)} x={-690} y={-430} size={30} />);
  const single = values.length === 1;
  const cols = single ? [0] : [-420, 420];
  const size = single ? displaySize([values[0]?.value ?? ''], 1500, 340, 140) : displaySize(values.map((v) => v.value), 720, 330, 160);
  values.forEach((value, i) => {
    stage.add(<Txt ref={valRefs[i]} text={value.value} fontFamily={DISPLAY} fontSize={size} fill={i === 1 ? p.accent : p.paper} x={cols[i]} y={-60} opacity={0} scale={0.4} />);
    stage.add(<Txt ref={labelRefs[i]} text={value.label.toUpperCase()} fontFamily={SANS} fontWeight={700} fontSize={44} fill={p.paper} x={cols[i]} y={size * 0.62 - 30} opacity={0} letterSpacing={2} textAlign={'center'} width={640} textWrap={true} />);
  });
  if (!single) stage.add(<Rect width={10} height={420} fill={p.ink} opacity={0.55} x={0} y={-40} />);
  if (s.caption && cap) {
    stage.add(<Txt ref={cap} text={s.caption} fontFamily={SANS} fontWeight={600} fontSize={44} fill={p.paper} x={0} y={420} opacity={0} textAlign={'center'} width={1560} textWrap={true} />);
  }
  ring().rotation(-25);
  ring().rotation(10, s.duration, linear);
  yield* all(
    ...(chip ? [chain(waitFor(0.04), chip().opacity(1, 0.3))] : []),
    ...valRefs.map((ref, i) => chain(waitFor(0.1 + i * 0.12), all(ref().opacity(1, 0.24, Ease), ref().scale(1, 0.5, Ease)))),
    ...labelRefs.map((ref, i) => chain(waitFor(0.34 + i * 0.12), ref().opacity(1, 0.3))),
    ...(cap ? [chain(waitFor(0.52), cap().opacity(1, 0.3))] : []),
  );
  yield* holdAndExit(stage, s, sceneStart);
}

function* tacticBoard(stage: Node, s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}, sceneStart: number) {
  const chip = createRef<Rect>();
  const title = createRef<Txt>();
  const cap = s.caption ? createRef<Txt>() : null;
  const boardG = createRef<Node>();
  const markers = s.markers ?? [];
  const arrows = s.arrows ?? [];
  const arrowRefs = arrows.map(() => createRef<Path>());
  const bx = 420;
  const by = 50;
  const bw = 880;
  const bh = 640;
  const px = (x: number) => bx - bw / 2 + (x / 100) * bw;
  const py = (y: number) => by - bh / 2 + (y / 100) * bh;

  stage.add(<Img src={`${ASSET_BASE}/dots-fade-left.png`} width={1920} height={1080} opacity={0.4} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE PROBLEM'} bg={p.ink} fg={chipFg(s, p)} x={-560} y={-430} size={30} />);
  const lines = s.lines ?? [];
  const size = displaySize(lines, 660, 190, 74);
  stage.add(<Txt ref={title} text={lines.join('\n')} fontFamily={DISPLAY} fontSize={size} fill={p.paper} x={-560} y={-90} opacity={0} textAlign={'center'} />);
  if (s.caption && cap) stage.add(<Txt ref={cap} text={s.caption} fontFamily={SANS} fontWeight={700} fontSize={40} fill={p.paper} x={-560} y={270} opacity={0} textAlign={'center'} width={660} textWrap={true} />);
  if (s.boardLabel) stage.add(<Chip text={s.boardLabel} bg={p.accent} fg={'#141414'} x={-560} y={400} size={28} />);

  stage.add(
    <Node ref={boardG} opacity={0} scale={0.86}>
      <Rect width={bw + 40} height={bh + 40} radius={18} fill={p.ink} x={bx + 14} y={by + 16} />
      <Rect width={bw} height={bh} radius={14} fill={'#116A44'} x={bx} y={by} />
      <Rect width={bw} height={bh} radius={14} fill={'#0C5536'} clip={true} x={bx} y={by} />
      {[0, 1, 2, 3, 4].map((i) => (
        <Rect width={bw / 10} height={bh} fill={'#0E6040'} x={bx - bw / 2 + (bw / 10) * (i * 2 + 0.5)} y={by} opacity={0.5} />
      ))}
      <Rect width={bw - 70} height={bh - 70} radius={4} stroke={'#FFF4E4'} lineWidth={6} fill={'transparent'} x={bx} y={by} />
      <Line points={[[px(50), py(5)], [px(50), py(95)]]} stroke={'#FFF4E4'} lineWidth={6} />
      <Circle width={150} height={150} stroke={'#FFF4E4'} lineWidth={6} fill={'transparent'} x={px(50)} y={py(50)} />
      <Rect width={bw * 0.16} height={bh * 0.48} stroke={'#FFF4E4'} lineWidth={6} fill={'transparent'} x={px(11)} y={py(50)} />
      <Rect width={bw * 0.16} height={bh * 0.48} stroke={'#FFF4E4'} lineWidth={6} fill={'transparent'} x={px(89)} y={py(50)} />
      <Rect width={bw * 0.07} height={bh * 0.24} stroke={'#FFF4E4'} lineWidth={6} fill={'transparent'} x={px(6.5)} y={py(50)} />
      <Rect width={bw * 0.07} height={bh * 0.24} stroke={'#FFF4E4'} lineWidth={6} fill={'transparent'} x={px(93.5)} y={py(50)} />
      {markers.map((m, i) => (
        <Circle
          width={m.label.length > 3 ? 96 : 66}
          height={m.label.length > 3 ? 66 : 66}
          fill={m.team === 'home' ? p.accent : m.highlight ? p.accent : '#FFF4E4'}
          stroke={'#141414'}
          lineWidth={5}
          x={px(m.x)}
          y={py(m.y)}
        >
          <Txt text={m.label} fontFamily={DISPLAY} fontSize={m.label.length > 3 ? 28 : 30} fill={'#141414'} />
        </Circle>
      ))}
      {arrows.map((a, i) => {
        const mx = (a.x1 + a.x2) / 2;
        const my = (a.y1 + a.y2) / 2 - (a.curve ?? 10);
        return <Path ref={arrowRefs[i]} data={`M ${px(a.x1)} ${py(a.y1)} Q ${px(mx)} ${py(my)} ${px(a.x2)} ${py(a.y2)}`} stroke={p.accent} lineWidth={12} fill={'transparent'} end={0} lineCap={'round'} />;
      })}
    </Node>,
  );
  yield* all(
    chain(waitFor(0.05), chip().opacity(1, 0.3)),
    chain(waitFor(0.1), all(title().opacity(1, 0.3), title().y(-130, 0.45, Ease))),
    chain(waitFor(0.24), all(boardG().opacity(1, 0.36, Ease), boardG().scale(1, 0.5, Ease))),
    ...(cap ? [chain(waitFor(0.5), cap().opacity(1, 0.3))] : []),
  );
  yield* all(...arrowRefs.map((ref, i) => chain(waitFor(0.12 + i * 0.14), ref().end(1, 0.7, Ease))));
  yield* holdAndExit(stage, s, sceneStart);
}

function* docStamp(stage: Node, s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}, sceneStart: number) {
  const doc = createRef<Rect>();
  const stamp = createRef<Rect>();
  const stampTxt = createRef<Txt>();
  const chip = createRef<Rect>();
  const lines = s.lines ?? [];
  const lineRefs = lines.map(() => createRef<Txt>());
  const cap = s.caption ? createRef<Txt>() : null;
  stage.add(<Img src={`${ASSET_BASE}/dots-fade-left.png`} width={1920} height={1080} opacity={0.4} />);
  stage.add(<Rect ref={doc} layout={false} width={600} height={760} radius={8} fill={'#FFF4E4'} x={430} y={20} rotation={4} scale={0.8} opacity={0}>
    <Txt text={'REAL MADRID C.F.'} fontFamily={DISPLAY} fontSize={44} fill={'#141414'} x={0} y={-300} />
    <Rect width={460} height={8} fill={'#141414'} x={0} y={-250} />
    <Txt text={'PLAYER CONTRACT'} fontFamily={SANS} fontWeight={700} fontSize={36} fill={'#141414'} x={0} y={-200} letterSpacing={3} />
    {[-130, -80, -30, 20].map((yy, i) => (
      <Rect key={`r${i}`} width={i === 3 ? 260 : 460} height={10} fill={'#C9B8A6'} x={i === 3 ? -100 : 0} y={yy} />
    ))}
    <Txt text={'VINÍCIUS JÚNIOR'} fontFamily={DISPLAY} fontSize={46} fill={'#141414'} x={0} y={100} />
    <Txt text={'UNTIL 30 JUNE'} fontFamily={SANS} fontWeight={700} fontSize={32} fill={'#141414'} x={0} y={150} letterSpacing={2} />
  </Rect>);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE TURN'} bg={p.accent} fg={'#141414'} x={-600} y={-430} size={30} />);
  const size = displaySize(lines, 620, 170, 70);
  lines.forEach((line, i) => {
    stage.add(<Txt ref={lineRefs[i]} text={line} fontFamily={DISPLAY} fontSize={size} fill={p.paper} x={-640} y={-130 + i * size * 1.06} opacity={0} />);
  });
  if (s.caption && cap) stage.add(<Txt ref={cap} text={s.caption} fontFamily={SANS} fontWeight={600} fontSize={40} fill={p.paper} x={-620} y={220} opacity={0} textAlign={'center'} width={660} textWrap={true} />);
  stage.add(
    <Rect ref={stamp} layout={false} width={520} height={230} radius={16} stroke={p.accent} lineWidth={12} fill={'#141414'} x={470} y={170} rotation={-9} scale={3.2} opacity={0}>
      <Txt ref={stampTxt} text={s.word ?? '2032'} fontFamily={DISPLAY} fontSize={170} fill={p.accent} x={0} y={-4} />
    </Rect>,
  );
  yield* all(
    chain(waitFor(0.05), chip().opacity(1, 0.3)),
    chain(waitFor(0.08), all(doc().opacity(1, 0.3), doc().scale(1, 0.45, Ease))),
    ...lineRefs.map((ref, i) => chain(waitFor(0.2 + i * 0.1), all(ref().opacity(1, 0.3, Ease), ref().x(-560, 0.4, Ease)))),
    chain(waitFor(0.56), all(stamp().opacity(1, 0.14, Ease), stamp().scale(1, 0.25, easeInCubic))),
    ...(cap ? [chain(waitFor(0.6), cap().opacity(1, 0.3))] : []),
  );
  yield* holdAndExit(stage, s, sceneStart);
}

function* splitTwo(stage: Node, s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}, sceneStart: number) {
  const p1 = createRef<Img>();
  const p2 = createRef<Img>();
  const f1 = createRef<Rect>();
  const f2 = createRef<Rect>();
  const word = createRef<Txt>();
  const c1 = s.photoCaption ? createRef<Txt>() : null;
  const c2 = s.photo2Caption ? createRef<Txt>() : null;
  const title = s.lines?.[0] ?? s.word ?? '';
  stage.add(<Img src={`${ASSET_BASE}/dots-fade-bottom.png`} width={1920} height={1080} opacity={0.3} />);
  stage.add(<Rect ref={f1} width={720} height={600} radius={14} fill={p.ink} x={-450} y={-40} rotation={-2.4} opacity={0} />);
  stage.add(<Img ref={p1} src={s.photoSrc ?? ''} width={692} height={572} radius={10} x={-450} y={-40} rotation={-2.4} opacity={0} />);
  stage.add(<Rect ref={f2} width={720} height={600} radius={14} fill={p.ink} x={450} y={-40} rotation={2.4} opacity={0} />);
  stage.add(<Img ref={p2} src={s.photo2Src ?? ''} width={692} height={572} radius={10} x={450} y={-40} rotation={2.4} opacity={0} />);
  if (c1 && s.photoCaption) stage.add(<Txt ref={c1} text={s.photoCaption.toUpperCase()} fontFamily={DISPLAY} fontSize={46} fill={p.ink} x={-450} y={305} opacity={0} width={680} textAlign={'center'} textWrap={true} />);
  if (c2 && s.photo2Caption) stage.add(<Txt ref={c2} text={s.photo2Caption.toUpperCase()} fontFamily={DISPLAY} fontSize={46} fill={p.ink} x={450} y={305} opacity={0} width={680} textAlign={'center'} textWrap={true} />);
  const titleSize = displaySize([title], 1500, 120, 70);
  stage.add(<Txt ref={word} text={title} fontFamily={DISPLAY} fontSize={titleSize} fill={p.paper} x={0} y={-340} opacity={0} />);
  if (s.caption) stage.add(<Txt text={s.caption} fontFamily={SANS} fontWeight={700} fontSize={40} fill={p.ink} x={0} y={445} textAlign={'center'} width={1620} textWrap={true} />);
  f1().x(-900);
  p1().x(-900);
  f2().x(900);
  p2().x(900);
  yield* all(
    chain(waitFor(0.04), all(word().opacity(1, 0.3), word().y(-430, 0.4, Ease))),
    chain(waitFor(0.08), all(f1().opacity(1, 0.4), f1().x(-450, 0.55, Ease), p1().opacity(1, 0.4), p1().x(-450, 0.55, Ease))),
    chain(waitFor(0.14), all(f2().opacity(1, 0.4), f2().x(450, 0.55, Ease), p2().opacity(1, 0.4), p2().x(450, 0.55, Ease))),
    ...(c1 ? [chain(waitFor(0.36), c1().opacity(1, 0.3))] : []),
    ...(c2 ? [chain(waitFor(0.42), c2().opacity(1, 0.3))] : []),
  );
  yield* holdAndExit(stage, s, sceneStart);
}

function* endCard(stage: Node, s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}, sceneStart: number) {
  const img = createRef<Img>();
  const q = createRef<Txt>();
  const cta = createRef<Rect>();
  const logo = createRef<Txt>();
  const block = createRef<Rect>();
  stage.add(<Img ref={img} src={`${ASSET_BASE}/paper-pink.png`} width={1920} height={1080} radius={0} />);
  stage.add(<Rect ref={block} width={520} height={56} fill={p.accent} x={-560} y={-330} rotation={-3} />);
  const question = s.question ?? s.lines?.join(' ') ?? '';
  const size = displaySize(question.split('\n'), 1640, 200, 80);
  stage.add(<Txt ref={q} text={question} fontFamily={DISPLAY} fontSize={size} fill={p.ink} x={0} y={-110} opacity={0} scale={0.86} textAlign={'center'} width={1760} textWrap={true} />);
  stage.add(
    <Rect ref={cta} layout padding={[18, 36]} fill={p.ink} radius={8} x={0} y={190} opacity={0}>
      <Txt text={s.cta ?? 'TELL ME IN THE COMMENTS'} fontFamily={DISPLAY} fontSize={52} fill={'#FFF4E4'} letterSpacing={1} />
    </Rect>,
  );
  stage.add(<Txt ref={logo} text={'FOOTBALL PLAYS'} fontFamily={DISPLAY} fontSize={44} fill={p.ink} x={0} y={390} opacity={0} letterSpacing={2} />);
  if (s.tag) stage.add(<Txt text={s.tag} fontFamily={SANS} fontWeight={600} fontSize={30} fill={p.ink} x={0} y={460} opacity={0.75} textAlign={'center'} width={1500} textWrap={true} />);
  yield* all(
    chain(waitFor(0.05), block().x(-560, 0.4, Ease)),
    chain(waitFor(0.14), all(q().opacity(1, 0.3, Ease), q().scale(1, 0.45, Ease))),
    chain(waitFor(0.46), all(cta().opacity(1, 0.28, Ease), cta().y(190, 0.35, Ease))),
    chain(waitFor(0.62), logo().opacity(1, 0.3)),
  );
  yield* holdAndExit(stage, s, sceneStart);
}

export default makeScene2D('film', function* (view) {
  view.fill('#F04F7E');
  for (let i = 0; i < scenes.length; i += 1) {
    const s = scenes[i];
    const p = PALETTES[s.palette] ?? PALETTES.pink;
    const stageRef = createRef<Node>();
    view.add(<Node ref={stageRef} />);
    const stage = stageRef();
    const sceneStart = useTime();
    stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
    switch (s.layout) {
      case 'title_card':
        yield* titleCard(stage, s, p, sceneStart);
        break;
      case 'photo_full':
        yield* photoFull(stage, s, p, sceneStart);
        break;
      case 'photo_right':
        yield* photoRight(stage, s, p, sceneStart);
        break;
      case 'headline_wall':
        yield* headlineWall(stage, s, p, sceneStart);
        break;
      case 'stat_burst':
        yield* statBurst(stage, s, p, sceneStart);
        break;
      case 'tactic_board':
        yield* tacticBoard(stage, s, p, sceneStart);
        break;
      case 'doc_stamp':
        yield* docStamp(stage, s, p, sceneStart);
        break;
      case 'split_two':
        yield* splitTwo(stage, s, p, sceneStart);
        break;
      case 'end_card':
        yield* endCard(stage, s, p, sceneStart);
        break;
      default:
        yield* titleCard(stage, s, p, sceneStart);
    }
    stage.remove();
  }
  yield* waitFor(0.05);
});
