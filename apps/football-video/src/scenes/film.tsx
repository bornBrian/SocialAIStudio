import { easeOutCubic, easeOutBack, linear } from '@revideo/core';
import { makeScene2D, Rect, Txt, Img, Path, Circle, Line, Node } from '@revideo/2d';
import { createRef, all, any, chain, waitFor, useScene, useTime } from '@revideo/core';
import { JSX } from '@revideo/2d/lib/jsx-runtime';
import storyData from '../story.json';

type SceneData = any;

const FPS = 30;
const DISPLAY = 'Anton';
const SANS = 'Barlow Condensed';
const Ease = easeOutCubic;

function chipFg(s: SceneData, p: {bg: string; ink: string; accent: string; paper: string}): string {
  return s.palette === 'navy' || s.palette === 'cream' ? p.bg : p.paper;
}

const PALETTES: Record<string, {bg: string; ink: string; accent: string; paper: string}> = {
  green:  {bg: '#337640', ink: '#FFF1DC', accent: '#FFD23F', paper: '#FFF1DC'},
  purple: {bg: '#5B42C4', ink: '#FFF1DC', accent: '#FFD23F', paper: '#FFF1DC'},
  desk:   {bg: '#575757', ink: '#FFF1DC', accent: '#C6976A', paper: '#FFF1DC'},
  pink:  {bg: '#C52A63', ink: '#FFF1DC', accent: '#FADF5A', paper: '#FFF1DC'},
  magenta:{bg: '#C52A63', ink: '#FFF1DC', accent: '#FADF5A', paper: '#FFF1DC'},
  blue:  {bg: '#0B7ECF', ink: '#FFF1DC', accent: '#FADF5A', paper: '#101C3D'},
  yellow:{bg: '#FFD23F', ink: '#101C3D', accent: '#F04F7E', paper: '#FFF1DC'},
  red:   {bg: '#E63B3B', ink: '#FFF1DC', accent: '#FFD23F', paper: '#101C3D'},
  teal:  {bg: '#0D8F8A', ink: '#FFF1DC', accent: '#FFD23F', paper: '#101C3D'},
  cream: {bg: '#FFF1DC', ink: '#101C3D', accent: '#F04F7E', paper: '#101C3D'},
  navy:  {bg: '#101C3D', ink: '#FFF1DC', accent: '#FFD23F', paper: '#FFF1DC'},
};

function displaySize(lines: string[], maxWidth: number, max: number, min: number): number {
  const longest = Math.max(1, ...lines.map((l) => l.length));
  const size = Math.floor(maxWidth / (longest * 0.52));
  return Math.max(min, Math.min(max, size));
}

function* typeText(ref: any, text: string, duration: number) {
  const chars = [...text];
  if (chars.length === 0) return;
  const step = Math.max(0.02, duration / chars.length);
  let acc = '';
  for (let i = 0; i <= chars.length; i++) {
    ref().text(chars.slice(0, i).join(''));
    if (i < chars.length) yield* waitFor(step);
  }
}

function* holdAndExit(stage: any, s: SceneData, sceneStart: any) {
  const dur = Number(s.duration ?? 5);
  const elapsed = useTime() - sceneStart;
  const wait = Math.max(0.1, dur - elapsed - 0.6);
  yield* waitFor(wait);
  yield* all(stage.opacity(0, 0.6, Ease));
}

function Chip(props: any) {
  return (
    <Rect ref={props.ref} layout padding={[10, 24]} radius={6} fill={props.bg} x={props.x} y={props.y} opacity={props.opacity ?? 1} scale={props.scale ?? 1}>
      <Txt text={props.text} fontFamily={DISPLAY} fontSize={props.size ?? 30} fill={props.fg} letterSpacing={2} />
    </Rect>
  );
}

function* titleCard(stage: any, s: any, p: any, sceneStart: any) {
  const lines = s.lines ?? [];
  const size = displaySize(lines, 1560, 200, 72);
  const chips = createRef<Rect>();
  const wordRefs = lines.map(() => createRef<Txt>());
  const bar = createRef<Rect>();
  const bigRef = createRef<Rect>();
  const words = s.word ? createRef<Txt>() : null;
  const caption = s.caption ? createRef<Txt>() : null;

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  // faint background word
  if (s.word) stage.add(<Txt ref={words} text={s.word} fontFamily={DISPLAY} fontSize={size * 2.2} fill={p.ink} x={620} y={260} opacity={0.10} rotation={-6} />);
  stage.add(<Chip ref={chips} text={s.kicker ?? 'FOOTBALL PLAYS'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  lines.forEach((line: string, i: number) => {
    stage.add(<Txt ref={wordRefs[i]} text={''} fontFamily={DISPLAY} fontSize={size} fill={i === lines.length - 1 && lines.length > 1 ? p.accent : p.paper} x={0} y={-170 + i * (size * 1.05)} textAlign={'center'} width={1700} />);
  });
  const barY = -170 + lines.length * (size * 1.05) - size * 0.2;
  stage.add(<Rect ref={bar} width={0} height={16} fill={p.accent} x={0} y={barY} />);
  if (caption && s.caption) stage.add(<Txt ref={caption} text={''} fontFamily={SANS} fontWeight={700} fontSize={40} fill={p.paper} x={0} y={barY + 86} textAlign={'center'} width={1500} />);
  if (s.badge) stage.add(<Rect ref={bigRef} layout={false} width={260} height={100} radius={8} fill={p.accent} x={640} y={-360} rotation={6} opacity={0} children={<Txt text={s.badge} fontFamily={DISPLAY} fontSize={44} fill={'#141414'} />} />);

  yield* chain(waitFor(0.05), chips().x(-680, 0.25, Ease));
  for (let i = 0; i < lines.length; i++) {
    yield* chain(waitFor(i === 0 ? 0.1 : 0.18), (wordRefs[i] as any)().opacity(1, 0.2));
    yield* typeText(wordRefs[i], lines[i], Math.max(0.6, lines[i].length / 9));
  }
  yield* bar().width(360, 0.5, Ease);
  if (caption && s.caption) yield* typeText(caption, s.caption, Math.max(0.8, s.caption.length / 10));
  if (s.badge) yield* all(bigRef().opacity(1, 0.3), bigRef().scale(1, 0.4, easeOutBack));
  yield* holdAndExit(stage, s, sceneStart);
}

function* photoFull(stage: any, s: any, p: any, sceneStart: any) {
  const photo = createRef<Img>();
  const dots = createRef<Img>();
  const word = createRef<Txt>();
  const chip = createRef<Rect>();
  const cap = s.caption ? createRef<Txt>() : null;
  const wordText = s.word ?? s.lines?.[0] ?? '';
  const wSize = displaySize([wordText], 1500, 260, 90);

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Img ref={photo} src={s.photoSrc ?? ''} width={1920} height={1080} opacity={0} />);
  stage.add(<Img ref={dots} src={`${(s.assetBase ?? '')}/dots-fade-bottom.png`} width={1920} height={1080} opacity={0} />);
  stage.add(<Rect width={1920} height={360} fill={p.ink} opacity={0.78} y={360} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'FOOTBALL PLAYS'} bg={p.accent} fg={'#141414'} x={-690} y={-430} size={30} />);
  stage.add(<Txt ref={word} text={''} fontFamily={DISPLAY} fontSize={wSize} fill={p.paper} x={0} y={300} opacity={0} scale={0.85} />);
  if (cap && s.caption) stage.add(<Txt ref={cap} text={''} fontFamily={SANS} fontWeight={700} fontSize={34} fill={p.paper} x={0} y={468} opacity={0} textAlign={'center'} width={1700} />);

  yield* all(photo().opacity(1, 0.4, Ease), chip().x(-690, 0.25, Ease));
  yield* all(word().opacity(1, 0.35), word().scale(1, 0.4, easeOutBack));
  yield* typeText(word, wordText, Math.max(0.7, wordText.length / 9));
  if (cap && s.caption) yield* typeText(cap, s.caption, Math.max(0.8, s.caption.length / 10));
  yield* holdAndExit(stage, s, sceneStart);
}

function* photoRight(stage: any, s: any, p: any, sceneStart: any) {
  const photo = createRef<Img>();
  const frame = createRef<Rect>();
  const chip = createRef<Rect>();
  const lines = s.lines ?? [];
  const size = displaySize(lines, 820, 110, 46);
  const lineRefs = lines.map(() => createRef<Txt>());
  const caption = s.caption ? createRef<Txt>() : null;

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Rect ref={frame} width={820} height={900} radius={18} fill={p.ink} x={-520} y={0} opacity={0} rotation={-2} />);
  stage.add(<Img ref={photo} src={s.photoSrc ?? ''} width={790} height={870} radius={14} x={-520} y={0} opacity={0} rotation={-2} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE STORY'} bg={p.accent} fg={'#141414'} x={360} y={-430} size={30} />);
  lines.forEach((line: string, i: number) => {
    stage.add(<Txt ref={lineRefs[i]} text={''} fontFamily={DISPLAY} fontSize={size} fill={p.paper} x={420} y={-300 + i * (size * 1.08)} width={900} textAlign={'left'} />);
  });
  if (caption && s.caption) stage.add(<Txt ref={caption} text={''} fontFamily={SANS} fontWeight={700} fontSize={36} fill={p.ink} x={420} y={340} width={900} />);

  yield* all(frame().opacity(1, 0.3, Ease), photo().opacity(1, 0.4, Ease), chip().x(360, 0.25, Ease));
  for (let i = 0; i < lines.length; i++) {
    yield* typeText(lineRefs[i], lines[i], Math.max(0.5, lines[i].length / 10));
  }
  if (caption && s.caption) yield* typeText(caption, s.caption, Math.max(0.7, s.caption.length / 10));
  yield* holdAndExit(stage, s, sceneStart);
}

function* headlineWall(stage: any, s: any, p: any, sceneStart: any) {
  const headlines = (s.headlines ?? []).slice(0, 4);
  const chip = createRef<Rect>();
  const cardRefs = headlines.map(() => createRef<Rect>());
  const textRefs = headlines.map(() => createRef<Txt>());
  const sourceRefs = headlines.map(() => createRef<Txt>());

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE STORY'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  const xs = [-470, 470, -470, 470];
  const ys = [-120, -120, 260, 260];
  headlines.forEach((head: any, i: number) => {
    stage.add(<Rect ref={cardRefs[i]} width={820} height={260} radius={12} fill={'#FFF4E4'} x={xs[i]} y={ys[i]} rotation={i % 2 === 0 ? -1.6 : 1.6} scale={0.7} opacity={0} />);
    stage.add(<Txt ref={sourceRefs[i]} text={''} fontFamily={DISPLAY} fontSize={30} fill={'#141414'} x={xs[i]} y={ys[i] - 86} textAlign={'center'} width={760} />);
    stage.add(<Txt ref={textRefs[i]} text={''} fontFamily={SANS} fontWeight={700} fontSize={34} fill={'#141414'} x={xs[i]} y={ys[i] + 10} textAlign={'center'} width={760} />);
  });
  if (s.caption) stage.add(<Txt text={s.caption} fontFamily={SANS} fontWeight={700} fontSize={38} fill={p.paper} x={0} y={470} textAlign={'center'} width={1700} />);

  yield* chip().x(-680, 0.25, Ease);
  for (let i = 0; i < headlines.length; i++) {
    yield* all(cardRefs[i]().opacity(1, 0.3), cardRefs[i]().scale(1, 0.35, easeOutBack));
    const head: any = headlines[i];
    yield* typeText(sourceRefs[i], String(head.source ?? '').toUpperCase(), 0.5);
    yield* typeText(textRefs[i], String(head.text ?? ''), 0.9);
  }
  yield* holdAndExit(stage, s, sceneStart);
}

function* statBurst(stage: any, s: any, p: any, sceneStart: any) {
  const chip = createRef<Rect>();
  const num = createRef<Txt>();
  const label = createRef<Txt>();
  const note = s.note ? createRef<Txt>() : null;
  const value = String(s.values?.[0]?.value ?? s.values?.[0] ?? '');

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE NUMBER'} bg={p.ink} fg={chipFg(s, p)} x={-560} y={-430} size={30} />);
  stage.add(<Txt ref={num} text={''} fontFamily={DISPLAY} fontSize={300} fill={p.accent} x={0} y={-60} opacity={0} scale={0.6} />);
  stage.add(<Txt ref={label} text={''} fontFamily={SANS} fontWeight={700} fontSize={52} fill={p.paper} x={0} y={230} textAlign={'center'} width={1600} />);
  if (note && s.note) stage.add(<Txt ref={note} text={''} fontFamily={SANS} fontWeight={600} fontSize={34} fill={p.ink} x={0} y={360} textAlign={'center'} width={1500} />);

  yield* chip().x(-560, 0.25, Ease);
  yield* all(num().opacity(1, 0.3), num().scale(1, 0.45, easeOutBack));
  yield* typeText(num, value, 0.9);
  if (s.values?.[0]?.label) yield* typeText(label, String(s.values[0].label).toUpperCase(), 1.0);
  if (note && s.note) yield* typeText(note, String(s.note), 0.9);
  yield* holdAndExit(stage, s, sceneStart);
}

function* tacticBoard(stage: any, s: any, p: any, sceneStart: any) {
  const pitch = createRef<Rect>();
  const title = createRef<Txt>();
  const chip = createRef<Rect>();
  const caption = s.caption ? createRef<Txt>() : null;
  const lines = s.lines ?? [];
  const size = displaySize(lines, 700, 96, 48);
  const arrowRefs = (s.arrows ?? []).map(() => createRef<Path>());
  const markerRefs = (s.markers ?? []).map(() => createRef<Rect>());
  const hlRefs = (s.markers ?? []).map((m: any) => m.highlight ? createRef<Circle>() : null);

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE PROBLEM'} bg={p.ink} fg={chipFg(s, p)} x={-560} y={-430} size={30} />);
  stage.add(<Rect ref={pitch} width={760} height={820} radius={12} fill={'#1E7A46'} stroke={'#FFFFFF'} lineWidth={6} x={360} y={20} opacity={0} />);
  // pitch lines
  stage.add(<Rect width={760} height={6} fill={'#FFFFFF'} x={360} y={20} opacity={0.9} />);
  stage.add(<Circle width={150} height={150} stroke={'#FFFFFF'} lineWidth={6} fill={'transparent'} x={360} y={20} opacity={0.9} />);
  stage.add(<Rect width={760} height={6} fill={'#FFFFFF'} x={360} y={-390} opacity={0.9} />);
  stage.add(<Rect width={760} height={6} fill={'#FFFFFF'} x={360} y={430} opacity={0.9} />);
  (s.markers ?? []).forEach((m: any, i: number) => {
    const x = 360 + (m.x ?? 0) * 3.4;
    const y = 20 + (m.y ?? 0) * 3.6;
    if (m.highlight) stage.add(<Circle ref={hlRefs[i] as any} width={96} height={96} fill={'transparent'} opacity={0} x={x} y={y} stroke={'#FADF5A'} lineWidth={6} />);
    stage.add(<Rect ref={markerRefs[i]} width={110} height={46} radius={23} fill={m.color ?? p.accent} stroke={'#FFFFFF'} lineWidth={4} x={x} y={y} opacity={0} children={<Txt text={m.label ?? ''} fontFamily={DISPLAY} fontSize={22} fill={'#141414'} />} />);
  });
  (s.arrows ?? []).forEach((a: any, i: number) => {
    const x1 = 360 + a.x1 * 3.4, y1 = 20 + a.y1 * 3.6;
    const x2 = 360 + a.x2 * 3.4, y2 = 20 + a.y2 * 3.6;
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2 - 40;
    stage.add(<Path ref={arrowRefs[i]} data={`M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`} stroke={p.accent} lineWidth={10} fill={'transparent'} end={0} lineCap={'round'} />);
  });
  stage.add(<Txt ref={title} text={''} fontFamily={DISPLAY} fontSize={size} fill={p.paper} x={-560} y={-90} textAlign={'center'} width={720} />);
  if (caption && s.caption) stage.add(<Txt ref={caption} text={''} fontFamily={SANS} fontWeight={700} fontSize={38} fill={p.paper} x={-560} y={290} textAlign={'center'} width={680} />);
  if (s.boardLabel) stage.add(<Chip text={s.boardLabel} bg={p.accent} fg={'#141414'} x={360} y={470} size={26} />);

  yield* all(pitch().opacity(1, 0.3, Ease), chip().x(-560, 0.25, Ease));
  yield* all(...markerRefs.map((r: any) => r().opacity(1, 0.3, Ease)), ...hlRefs.filter(Boolean).map((r: any) => all(r().opacity(1, 0.3, Ease), r().scale(1.3, 0.4, easeOutBack))));
  yield* typeText(title, lines.join('\n'), Math.max(0.8, lines.join(' ').length / 9));
  yield* all(...arrowRefs.map((ref: any, i: number) => chain(waitFor(0.1 + i * 0.12), ref().end(1, 0.7, Ease))));
  if (caption && s.caption) yield* typeText(caption, s.caption, Math.max(0.8, s.caption.length / 10));
  yield* holdAndExit(stage, s, sceneStart);
}

function* docStamp(stage: any, s: any, p: any, sceneStart: any) {
  const doc = createRef<Rect>();
  const stamp = createRef<Rect>();
  const chip = createRef<Rect>();
  const lines = s.lines ?? [];
  const size = displaySize(lines, 620, 62, 34);
  const lineRefs = lines.map(() => createRef<Txt>());
  const caption = s.caption ? createRef<Txt>() : null;

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE CONTRACT'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  stage.add(<Rect ref={doc} width={760} height={860} radius={14} fill={'#FFF4E4'} stroke={p.ink} lineWidth={6} x={-420} y={20} opacity={0} rotation={-1.5} />);
  lines.forEach((line: string, i: number) => {
    stage.add(<Txt ref={lineRefs[i]} text={''} fontFamily={SANS} fontWeight={600} fontSize={size} fill={'#141414'} x={-420} y={-300 + i * (size * 1.25)} textAlign={'center'} width={680} />);
  });
  stage.add(<Rect ref={stamp} width={520} height={230} radius={16} stroke={p.accent} lineWidth={12} fill={'#141414'} x={470} y={170} rotation={-9} scale={3.2} opacity={0} children={<Txt text={s.badge ?? '2032'} fontFamily={DISPLAY} fontSize={74} fill={p.accent} />} />);
  if (caption && s.caption) stage.add(<Txt ref={caption} text={''} fontFamily={SANS} fontWeight={700} fontSize={38} fill={p.paper} x={470} y={430} textAlign={'center'} width={560} />);

  yield* all(doc().opacity(1, 0.3, Ease), chip().x(-680, 0.25, Ease));
  for (let i = 0; i < lines.length; i++) yield* typeText(lineRefs[i], lines[i], Math.max(0.5, lines[i].length / 10));
  yield* all(stamp().opacity(1, 0.35), stamp().scale(1, 0.5, easeOutBack));
  if (caption && s.caption) yield* typeText(caption, s.caption, Math.max(0.7, s.caption.length / 10));
  yield* holdAndExit(stage, s, sceneStart);
}

function* splitTwo(stage: any, s: any, p: any, sceneStart: any) {
  const f1 = createRef<Rect>();
  const p1 = createRef<Img>();
  const f2 = createRef<Rect>();
  const p2 = createRef<Img>();
  const c1 = s.photoCaption ? createRef<Txt>() : null;
  const c2 = s.photo2Caption ? createRef<Txt>() : null;
  const word = createRef<Txt>();
  const title = s.lines?.[0] ?? s.word ?? '';
  const titleSize = displaySize([title], 1500, 110, 60);

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Rect ref={f1} width={720} height={600} radius={14} fill={p.ink} x={-450} y={-40} rotation={-2.4} opacity={0} />);
  stage.add(<Img ref={p1} src={s.photoSrc ?? ''} width={692} height={572} radius={10} x={-450} y={-40} rotation={-2.4} opacity={0} />);
  stage.add(<Rect ref={f2} width={720} height={600} radius={14} fill={p.ink} x={450} y={-40} rotation={2.4} opacity={0} />);
  stage.add(<Img ref={p2} src={s.photo2Src ?? ''} width={692} height={572} radius={10} x={450} y={-40} rotation={2.4} opacity={0} />);
  if (c1 && s.photoCaption) stage.add(<Txt ref={c1} text={''} fontFamily={DISPLAY} fontSize={44} fill={p.ink} x={-450} y={305} textAlign={'center'} width={680} />);
  if (c2 && s.photo2Caption) stage.add(<Txt ref={c2} text={''} fontFamily={DISPLAY} fontSize={44} fill={p.ink} x={450} y={305} textAlign={'center'} width={680} />);
  stage.add(<Txt ref={word} text={''} fontFamily={DISPLAY} fontSize={titleSize} fill={p.paper} x={0} y={-340} textAlign={'center'} width={1500} />);
  if (s.caption) stage.add(<Txt text={s.caption} fontFamily={SANS} fontWeight={700} fontSize={38} fill={p.ink} x={0} y={445} textAlign={'center'} width={1620} />);

  yield* all(f1().opacity(1, 0.4, Ease), p1().opacity(1, 0.6, Ease), f2().opacity(1, 0.4, Ease), p2().opacity(1, 0.6, Ease));
  yield* typeText(word, title, Math.max(0.7, title.length / 9));
  if (c1 && s.photoCaption) yield* typeText(c1, String(s.photoCaption).toUpperCase(), 0.6);
  if (c2 && s.photo2Caption) yield* typeText(c2, String(s.photo2Caption).toUpperCase(), 0.6);
  yield* holdAndExit(stage, s, sceneStart);
}

function* endCard(stage: any, s: any, p: any, sceneStart: any) {
  const question = createRef<Txt>();
  const cta = createRef<Rect>();
  const chip = createRef<Rect>();
  const lines = (s.question ?? '').split('\n');
  const size = displaySize(lines.length ? lines : ['?'], 1760, 150, 70);

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.tag ?? 'THE QUESTION'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  stage.add(<Txt ref={question} text={''} fontFamily={DISPLAY} fontSize={size} fill={p.paper} x={0} y={-60} textAlign={'center'} width={1760} />);
  stage.add(<Rect ref={cta} layout padding={[18, 36]} radius={8} fill={p.ink} x={0} y={260} opacity={0} children={<Txt text={s.cta ?? 'TELL ME IN THE COMMENTS'} fontFamily={DISPLAY} fontSize={52} fill={'#FFF4E4'} letterSpacing={1} />} />);
  if (s.caption) stage.add(<Txt text={s.caption} fontFamily={SANS} fontWeight={700} fontSize={38} fill={p.ink} x={0} y={430} textAlign={'center'} width={1600} />);

  yield* chip().x(-680, 0.25, Ease);
  yield* typeText(question, (s.question ?? '').replace(/\n/g, ' '), Math.max(1.0, (s.question ?? '').length / 9));
  yield* cta().opacity(1, 0.35);
  yield* holdAndExit(stage, s, sceneStart);
}

function* searchMockup(stage: any, s: any, p: any, sceneStart: any) {
  const chip = createRef<Rect>();
  const card = createRef<Rect>();
  const bar = createRef<Rect>();
  const query = createRef<Txt>();
  const results = (s.lines ?? []).map(() => createRef<Txt>());
  const qText = s.word ?? s.lines?.[0] ?? '';

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'SEARCH'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  stage.add(<Rect ref={card} width={1320} height={720} radius={24} fill={'#FFFFFF'} x={0} y={40} opacity={0} />);
  stage.add(<Rect ref={bar} width={1180} height={70} radius={35} fill={'#F1F3F4'} stroke={'#DADCE0'} lineWidth={2} x={0} y={-260} opacity={0} />);
  stage.add(<Txt ref={query} text={''} fontFamily={SANS} fontWeight={600} fontSize={34} fill={'#202124'} x={-520} y={-260} textAlign={'left'} width={1080} />);
  (s.lines ?? []).forEach((line: string, i: number) => {
    stage.add(<Txt ref={results[i]} text={''} fontFamily={SANS} fontWeight={500} fontSize={30} fill={'#1A0DAB'} x={-560} y={-120 + i * 90} textAlign={'left'} width={1120} />);
  });
  if (s.caption) stage.add(<Txt text={s.caption} fontFamily={SANS} fontWeight={600} fontSize={34} fill={p.paper} x={0} y={470} textAlign={'center'} width={1700} />);

  yield* all(card().opacity(1, 0.4, Ease), chip().x(-680, 0.25, Ease));
  yield* bar().opacity(1, 0.25);
  yield* typeText(query, qText, Math.max(0.8, qText.length / 9));
  for (let i = 0; i < (s.lines ?? []).length; i++) {
    yield* typeText(results[i], String(s.lines[i]), 0.7);
  }
  yield* holdAndExit(stage, s, sceneStart);
}

function* statsCard(stage: any, s: any, p: any, sceneStart: any) {
  const chip = createRef<Rect>();
  const circle = createRef<Rect>();
  const photo = createRef<Img>();
  const lines = s.lines ?? [];
  const size = displaySize(lines, 900, 72, 40);
  const lineRefs = lines.map(() => createRef<Txt>());
  const caption = s.caption ? createRef<Txt>() : null;

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  // crowd silhouettes (head + body)
  for (let i = 0; i < 16; i++) {
    const cx = -920 + i * 120;
    stage.add(<Circle width={46} height={46} fill={p.ink} opacity={0.16} x={cx} y={395} />);
    stage.add(<Rect width={70} height={110} radius={35} fill={p.ink} opacity={0.14} x={cx} y={475} />);
  }
  stage.add(<Circle ref={circle} width={460} height={460} fill={p.accent} x={-620} y={-40} opacity={0} />);
  stage.add(<Img ref={photo} src={s.photoSrc ?? ''} width={420} height={420} radius={210} x={-620} y={-40} opacity={0} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE STATS'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  lines.forEach((line: string, i: number) => {
    stage.add(<Txt ref={lineRefs[i]} text={''} fontFamily={SANS} fontWeight={700} fontSize={size} fill={p.paper} x={260} y={-260 + i * (size * 1.35)} width={1180} textAlign={'left'} />);
  });
  if (caption && s.caption) stage.add(<Txt ref={caption} text={''} fontFamily={SANS} fontWeight={600} fontSize={36} fill={p.ink} x={260} y={260} width={1180} />);

  yield* all(circle().opacity(1, 0.4, Ease), photo().opacity(1, 0.6, Ease), chip().x(-680, 0.25, Ease));
  for (let i = 0; i < lines.length; i++) {
    yield* typeText(lineRefs[i], lines[i], Math.max(0.6, lines[i].length / 9));
  }
  if (caption && s.caption) yield* typeText(caption, s.caption, Math.max(0.7, s.caption.length / 10));
  yield* holdAndExit(stage, s, sceneStart);
}

function* jerseyBack(stage: any, s: any, p: any, sceneStart: any) {
  const jersey1 = createRef<Rect>();
  const jersey2 = createRef<Rect>();
  const name1 = createRef<Txt>();
  const num1 = createRef<Txt>();
  const chip = createRef<Rect>();
  const caption = s.caption ? createRef<Txt>() : null;
  const name = s.name ?? 'VINI JR.';
  const number = s.number ?? '7';

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE JERSEY'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  // jersey 1 (white)
  stage.add(<Rect ref={jersey1} width={560} height={700} radius={40} fill={'#FFFFFF'} x={0} y={40} opacity={0} />);
  stage.add(<Rect width={220} height={60} radius={30} fill={p.bg} x={0} y={-300} opacity={0} />);
  stage.add(<Txt ref={name1} text={''} fontFamily={DISPLAY} fontSize={64} fill={'#141414'} x={0} y={-120} textAlign={'center'} width={520} opacity={0} />);
  stage.add(<Txt ref={num1} text={''} fontFamily={DISPLAY} fontSize={220} fill={'#141414'} x={0} y={120} textAlign={'center'} width={520} opacity={0} />);
  // jersey 2 (cream)
  stage.add(<Rect ref={jersey2} width={560} height={700} radius={40} fill={'#F4ECD8'} x={0} y={40} opacity={0} />);
  if (caption && s.caption) stage.add(<Txt ref={caption} text={''} fontFamily={SANS} fontWeight={700} fontSize={40} fill={p.paper} x={0} y={460} textAlign={'center'} width={1600} />);

  yield* chip().x(-680, 0.25, Ease);
  yield* all(jersey1().opacity(1, 0.4, Ease), name1().opacity(1, 0.3), num1().opacity(1, 0.3));
  yield* typeText(name1, name, 0.7);
  yield* typeText(num1, number, 0.5);
  yield* jersey1().opacity(0.0, 0.5, Ease);
  yield* jersey2().opacity(1, 0.5, Ease);
  if (caption && s.caption) yield* typeText(caption, s.caption, Math.max(0.7, s.caption.length / 10));
  yield* holdAndExit(stage, s, sceneStart);
}

function* jerseyTitle(stage: any, s: any, p: any, sceneStart: any) {
  const chip = createRef<Rect>();
  const jersey = createRef<Rect>();
  const lines = s.lines ?? [];
  const size = displaySize(lines, 900, 120, 56);
  const lineRefs = lines.map(() => createRef<Txt>());
  const caption = s.caption ? createRef<Txt>() : null;

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE STORY'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  stage.add(<Rect ref={jersey} width={980} height={760} radius={46} fill={'#FADF5A'} x={0} y={40} opacity={0} rotation={-2} />);
  // collar notch
  stage.add(<Rect width={260} height={70} radius={35} fill={p.bg} x={0} y={-340} opacity={0} />);
  lines.forEach((line: string, i: number) => {
    stage.add(<Txt ref={lineRefs[i]} text={''} fontFamily={DISPLAY} fontSize={size} fill={'#141414'} x={0} y={-120 + i * (size * 1.05)} textAlign={'center'} width={900} />);
  });
  if (caption && s.caption) stage.add(<Txt ref={caption} text={''} fontFamily={SANS} fontWeight={700} fontSize={40} fill={p.paper} x={0} y={470} textAlign={'center'} width={1600} />);

  yield* all(jersey().opacity(1, 0.4, Ease), chip().x(-680, 0.25, Ease));
  for (let i = 0; i < lines.length; i++) yield* typeText(lineRefs[i], lines[i], Math.max(0.6, lines[i].length / 9));
  if (caption && s.caption) yield* typeText(caption, s.caption, Math.max(0.7, s.caption.length / 10));
  yield* holdAndExit(stage, s, sceneStart);
}

function* calendarFlip(stage: any, s: any, p: any, sceneStart: any) {
  const chip = createRef<Rect>();
  const headline = createRef<Txt>();
  const calendar = createRef<Rect>();
  const monthRef = createRef<Txt>();
  const note = s.caption ? createRef<Txt>() : null;
  const months = Array.isArray(s.months) ? s.months : ['2026 July'];
  const mug = createRef<Rect>();
  const pencil = createRef<Rect>();

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE CONTRACT'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  // props
  stage.add(<Rect ref={mug} width={120} height={150} radius={20} fill={p.accent} x={-760} y={260} opacity={0.85} />);
  stage.add(<Rect ref={pencil} width={260} height={14} radius={7} fill={p.paper} x={620} y={300} rotation={-18} opacity={0.9} />);
  if (s.headline) stage.add(<Txt ref={headline} text={''} fontFamily={DISPLAY} fontSize={72} fill={p.paper} x={0} y={-400} textAlign={'center'} width={1500} />);
  stage.add(<Rect ref={calendar} width={620} height={420} radius={18} fill={'#FFF4E4'} stroke={p.ink} lineWidth={6} x={0} y={60} opacity={0} />);
  stage.add(<Txt ref={monthRef} text={''} fontFamily={DISPLAY} fontSize={74} fill={'#141414'} x={0} y={60} textAlign={'center'} width={580} />);
  if (note && s.caption) stage.add(<Txt ref={note} text={''} fontFamily={SANS} fontWeight={700} fontSize={44} fill={p.accent} x={0} y={330} textAlign={'center'} width={900} />);

  yield* chip().x(-680, 0.25, Ease);
  if (s.headline) yield* typeText(headline, String(s.headline).toUpperCase(), 0.9);
  yield* calendar().opacity(1, 0.3, Ease);
  for (let i = 0; i < months.length; i++) {
    monthRef().text('');
    yield* typeText(monthRef, String(months[i]), 0.6);
    if (i < months.length - 1) {
      yield* all(calendar().scale(0.05, 0.18, Ease), monthRef().opacity(0, 0.18, Ease));
      calendar().scale(1); monthRef().opacity(1);
      yield* waitFor(0.15);
    }
  }
  if (note && s.caption) yield* typeText(note, String(s.caption), 0.7);
  yield* holdAndExit(stage, s, sceneStart);
}

function* phoneCall(stage: any, s: any, p: any, sceneStart: any) {
  const chip = createRef<Rect>();
  const phone = createRef<Rect>();
  const caller = createRef<Txt>();
  const timer = createRef<Txt>();
  const lines = s.lines ?? [];
  const size = displaySize(lines, 820, 62, 34);
  const lineRefs = lines.map(() => createRef<Txt>());
  const caption = s.caption ? createRef<Txt>() : null;
  const callerName = s.caller ?? 'Arsenal';

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'THE CALL'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  // phone
  stage.add(<Rect ref={phone} width={360} height={720} radius={40} fill={'#141414'} stroke={p.paper} lineWidth={6} x={-560} y={40} opacity={0} />);
  stage.add(<Rect width={300} height={90} radius={18} fill={p.accent} x={-560} y={-220} opacity={0.9} />);
  stage.add(<Txt ref={caller} text={''} fontFamily={DISPLAY} fontSize={46} fill={'#141414'} x={-560} y={-220} textAlign={'center'} width={290} />);
  stage.add(<Txt ref={timer} text={'00:00'} fontFamily={SANS} fontWeight={700} fontSize={40} fill={p.paper} x={-560} y={-120} textAlign={'center'} width={290} />);
  // text beside
  lines.forEach((line: string, i: number) => {
    stage.add(<Txt ref={lineRefs[i]} text={''} fontFamily={SANS} fontWeight={600} fontSize={size} fill={p.paper} x={360} y={-260 + i * (size * 1.35)} width={980} textAlign={'left'} />);
  });
  if (caption && s.caption) stage.add(<Txt ref={caption} text={''} fontFamily={SANS} fontWeight={700} fontSize={36} fill={p.ink} x={360} y={320} width={980} />);

  yield* all(phone().opacity(1, 0.4, Ease), chip().x(-680, 0.25, Ease));
  yield* typeText(caller, callerName, 0.5);
  // animate timer
  const end = Number(s.timerEnd ?? 7);
  for (let t = 0; t <= end; t++) {
    timer().text(`00:0${t}`.slice(-5));
    yield* waitFor(0.5);
  }
  for (let i = 0; i < lines.length; i++) yield* typeText(lineRefs[i], lines[i], Math.max(0.6, lines[i].length / 10));
  if (caption && s.caption) yield* typeText(caption, s.caption, Math.max(0.7, s.caption.length / 10));
  yield* holdAndExit(stage, s, sceneStart);
}

function* formCard(stage: any, s: any, p: any, sceneStart: any) {
  const chip = createRef<Rect>();
  const caption = s.caption ? createRef<Txt>() : null;
  const results = Array.isArray(s.results) ? s.results : [];
  const badgeRefs = results.map(() => createRef<Rect>());
  const letterRefs = results.map(() => createRef<Txt>());
  const scoreRefs = results.map(() => createRef<Txt>());

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Chip ref={chip} text={s.kicker ?? 'FORM'} bg={p.ink} fg={chipFg(s, p)} x={-680} y={-430} size={30} />);
  const startX = - (results.length * 200) / 2 + 100;
  results.forEach((r: any, i: number) => {
    const x = startX + i * 200;
    const res = String(r.result ?? r.r ?? 'W').toUpperCase();
    const col = res === 'W' ? '#3DDC97' : res === 'L' ? '#F2555A' : '#FFD23F';
    stage.add(<Rect ref={badgeRefs[i]} width={150} height={150} radius={12} fill={col} x={x} y={-40} opacity={0} scale={0.6} />);
    stage.add(<Txt ref={letterRefs[i]} text={''} fontFamily={DISPLAY} fontSize={74} fill={'#141414'} x={x} y={-60} textAlign={'center'} width={150} opacity={0} />);
    stage.add(<Txt ref={scoreRefs[i]} text={''} fontFamily={SANS} fontWeight={700} fontSize={26} fill={'#141414'} x={x} y={20} textAlign={'center'} width={150} opacity={0} />);
  });
  if (caption && s.caption) stage.add(<Txt ref={caption} text={''} fontFamily={SANS} fontWeight={700} fontSize={40} fill={p.paper} x={0} y={220} textAlign={'center'} width={1600} />);

  yield* chip().x(-680, 0.25, Ease);
  for (let i = 0; i < results.length; i++) {
    const r: any = results[i];
    const res = String(r.result ?? r.r ?? 'W').toUpperCase();
    yield* all(badgeRefs[i]().opacity(1, 0.25), badgeRefs[i]().scale(1, 0.3, easeOutBack));
    yield* letterRefs[i]().opacity(1, 0.2);
    letterRefs[i]().text(res);
    if (r.score) { scoreRefs[i]().opacity(1, 0.2); yield* typeText(scoreRefs[i], String(r.score), 0.4); }
    yield* waitFor(0.08);
  }
  if (caption && s.caption) yield* typeText(caption, s.caption, Math.max(0.7, s.caption.length / 10));
  yield* holdAndExit(stage, s, sceneStart);
}

function* tifoEnd(stage: any, s: any, p: any, sceneStart: any) {
  const chip = createRef<Rect>();
  const panel = createRef<Rect>();
  const question = createRef<Txt>();
  const cta = createRef<Rect>();
  const sub = createRef<Rect>();
  const watch = (s.watchNext ?? []).map(() => createRef<Rect>());
  const watchT = (s.watchNext ?? []).map(() => createRef<Txt>());
  const footer = createRef<Rect>();

  stage.add(<Rect width={1920} height={1080} fill={p.bg} />);
  stage.add(<Rect ref={panel} width={1720} height={900} radius={12} fill={'#F6DE5A'} x={0} y={0} opacity={0} />);
  stage.add(<Chip ref={chip} text={s.tag ?? 'THE QUESTION'} bg={'#141414'} fg={'#F6DE5A'} x={-680} y={-430} size={30} />);
  stage.add(<Txt ref={question} text={''} fontFamily={DISPLAY} fontSize={86} fill={'#141414'} x={0} y={-260} textAlign={'center'} width={1600} />);
  stage.add(<Rect ref={cta} layout padding={[16, 40]} radius={8} fill={'#141414'} x={0} y={-60} opacity={0} children={<Txt text={s.cta ?? 'TELL ME IN THE COMMENTS'} fontFamily={DISPLAY} fontSize={44} fill={'#F6DE5A'} />} />);
  // watch next boxes
  (s.watchNext ?? []).forEach((w: any, i: number) => {
    const x = -420 + i * 420;
    stage.add(<Rect ref={watch[i]} width={360} height={200} radius={8} fill={'#141414'} x={x} y={180} opacity={0} />);
    stage.add(<Txt ref={watchT[i]} text={''} fontFamily={SANS} fontWeight={700} fontSize={26} fill={'#F6DE5A'} x={x} y={180} textAlign={'center'} width={320} opacity={0} />);
  });
  // subscribe + footer panel
  stage.add(<Rect ref={sub} layout padding={[14, 34]} radius={6} fill={'#141414'} x={0} y={420} opacity={0} children={<Txt text={'SUBSCRIBE'} fontFamily={DISPLAY} fontSize={40} fill={'#F6DE5A'} />} />);
  stage.add(<Rect ref={footer} width={1720} height={90} radius={8} fill={'#141414'} x={0} y={520} opacity={0} children={<Txt text={s.footer ?? 'FOOTBALL PLAYS  •  THE WORLD\'S BEST FOOTBALL STORIES'} fontFamily={DISPLAY} fontSize={34} fill={'#F6DE5A'} />} />);
  if (s.caption) stage.add(<Txt text={s.caption} fontFamily={SANS} fontWeight={600} fontSize={26} fill={'#141414'} x={0} y={620} textAlign={'center'} width={1600} />);

  yield* panel().opacity(1, 0.4, Ease);
  yield* chip().x(-680, 0.25, Ease);
  yield* typeText(question, (s.question ?? '').replace(/\n/g, ' '), Math.max(1.0, (s.question ?? '').length / 9));
  yield* cta().opacity(1, 0.3);
  for (let i = 0; i < (s.watchNext ?? []).length; i++) {
    yield* all(watch[i]().opacity(1, 0.3), watchT[i]().opacity(1, 0.3));
    const w: any = s.watchNext[i];
    yield* typeText(watchT[i], String(w?.title ?? w ?? ''), 0.6);
  }
  yield* all(sub().opacity(1, 0.3), footer().opacity(1, 0.3));
  yield* holdAndExit(stage, s, sceneStart);
}

export default makeScene2D('film', function* (view) {
  const data: any = storyData;
  const scenes = data?.scenes ?? [];
  const assetBase = data?.assetBase ?? '/assets';
  for (const raw of scenes) {
    const s = { ...raw, assetBase };
    const p = PALETTES[s.palette] ?? PALETTES.pink;
    const stage = createRef<Node>();
    view.add(<Node ref={stage} opacity={1} />);
    const sceneStart = useTime();
    stage().add(<Rect width={1920} height={1080} fill={p.bg} />);
    const dur = Number(s.duration ?? 5);
    const runScene = (function* () {
      switch (s.layout) {
        case 'title_card': yield* titleCard(stage(), s, p, sceneStart); break;
        case 'photo_full': yield* photoFull(stage(), s, p, sceneStart); break;
        case 'photo_right': yield* photoRight(stage(), s, p, sceneStart); break;
        case 'headline_wall': yield* headlineWall(stage(), s, p, sceneStart); break;
        case 'stat_burst': yield* statBurst(stage(), s, p, sceneStart); break;
        case 'tactic_board': yield* tacticBoard(stage(), s, p, sceneStart); break;
        case 'doc_stamp': yield* docStamp(stage(), s, p, sceneStart); break;
        case 'split_two': yield* splitTwo(stage(), s, p, sceneStart); break;
        case 'stats_card': yield* statsCard(stage(), s, p, sceneStart); break;
        case 'search_mockup': yield* searchMockup(stage(), s, p, sceneStart); break;
        case 'jersey_back': yield* jerseyBack(stage(), s, p, sceneStart); break;
        case 'jersey_title': yield* jerseyTitle(stage(), s, p, sceneStart); break;
        case 'calendar_flip': yield* calendarFlip(stage(), s, p, sceneStart); break;
        case 'phone_call': yield* phoneCall(stage(), s, p, sceneStart); break;
        case 'form_card': yield* formCard(stage(), s, p, sceneStart); break;
        case 'tifo_end': yield* tifoEnd(stage(), s, p, sceneStart); break;
        case 'end_card': yield* endCard(stage(), s, p, sceneStart); break;
        case 'kinetic_typography':
        case 'timeline':
        case 'portrait_card':
        case 'split_comparison':
        case 'map_animation':
          yield* titleCard(stage(), s, p, sceneStart); break;
        default: yield* titleCard(stage(), s, p, sceneStart);
      }
    })();
    // Bound each scene to its declared duration so the total matches the storyboard.
    yield* any(runScene, waitFor(dur));
    stage().remove();
  }
});
