
import {
  AbsoluteFill,
  Composition,
  Img,
  Sequence,
  Video,
  interpolate,
  staticFile,
  useCurrentFrame,
} from "remotion";
import { selectedMedia } from "./generated-media";

const FPS = 30;

const fade = (
  frame: number,
  start: number,
  end: number,
  fadeIn = 12,
  fadeOut = 12,
) =>
  interpolate(
    frame,
    [start, start + fadeIn, end - fadeOut, end],
    [0, 1, 1, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    },
  );

const SceneText: React.FC<{
  start: number;
  end: number;
  children: React.ReactNode;
  fontSize?: number;
}> = ({ start, end, children, fontSize = 76 }) => {
  const frame = useCurrentFrame();
  const opacity = fade(frame, start, end);
  const y = interpolate(
    frame,
    [start, start + 18],
    [28, 0],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    },
  );

  return (
    <AbsoluteFill
      style={{
        justifyContent: "center",
        padding: "0 76px",
        opacity,
        transform: `translateY(${y}px)`,
      }}
    >
      <div
        style={{
          color: "white",
          fontSize,
          fontWeight: 750,
          lineHeight: 1.12,
          letterSpacing: -2,
          textShadow: "0 3px 24px rgba(0,0,0,0.25)",
        }}
      >
        {children}
      </div>
    </AbsoluteFill>
  );
};

const MyComponent: React.FC = () => {
  const frame = useCurrentFrame();

  const firstClip = selectedMedia[0];
  const secondClip = selectedMedia[1];
  const thirdClip = selectedMedia[2];

  const endOpacity = fade(frame, 330, 450, 15, 10);

  return (
    <AbsoluteFill style={{ backgroundColor: "#101010" }}>
      {/* Three automatically selected real footage clips */}
      <Sequence durationInFrames={105}>
        <Video
          src={staticFile(firstClip.src)}
          volume={0}
          style={{ width: "100%", height: "100%" }}
        />
      </Sequence>

      <Sequence from={105} durationInFrames={105}>
        <Video
          src={staticFile(secondClip.src)}
          volume={0}
          style={{ width: "100%", height: "100%" }}
        />
      </Sequence>

      <Sequence from={210} durationInFrames={120}>
        <Video
          src={staticFile(thirdClip.src)}
          volume={0}
          style={{ width: "100%", height: "100%" }}
        />
      </Sequence>

      {/* Consistent cinematic contrast */}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(180deg, rgba(0,0,0,0.42) 0%, rgba(0,0,0,0.08) 38%, rgba(0,0,0,0.28) 68%, rgba(0,0,0,0.82) 100%)",
        }}
      />

      {/* Brand label */}
      <div
        style={{
          position: "absolute",
          top: 100,
          left: 65,
          color: "rgba(255,255,255,0.86)",
          fontSize: 23,
          fontWeight: 600,
          letterSpacing: 5,
        }}
      >
        CLEARSKIN AI
      </div>

      {/* Opening hook */}
      <SceneText start={0} end={90} fontSize={76}>
        What if your
        <br />
        skincare routine
        <br />
        is missing
        <br />
        something?
      </SceneText>

      {/* Introduce the value */}
      <SceneText start={90} end={195} fontSize={72}>
        Understand
        <br />
        your skin's
        <br />
        appearance.
      </SceneText>

      {/* Product benefits */}
      <SceneText start={195} end={330} fontSize={69}>
        Scan your skin.
        <br />
        Track visible changes.
        <br />
        Build a routine
        <br />
        around your goals.
      </SceneText>

      {/* Final brand reveal */}
      <AbsoluteFill
        style={{
          justifyContent: "flex-end",
          alignItems: "center",
          padding: "0 55px 155px",
          opacity: endOpacity,
        }}
      >
        <Img
          src={staticFile("branding/clearskin-icon.png")}
          style={{
            width: 165,
            height: 165,
            objectFit: "contain",
            marginBottom: 30,
          }}
        />

        <div
          style={{
            color: "white",
            fontSize: 72,
            fontWeight: 800,
            letterSpacing: -3,
            textAlign: "center",
          }}
        >
          ClearSkin AI
        </div>

        <div
          style={{
            color: "rgba(255,255,255,0.85)",
            fontSize: 24,
            fontWeight: 500,
            letterSpacing: 4,
            marginTop: 16,
            textAlign: "center",
          }}
        >
          YOUR SKIN, MEASURED.
        </div>

        <div
          style={{
            color: "white",
            fontSize: 26,
            marginTop: 42,
            fontWeight: 600,
            textAlign: "center",
          }}
        >
          Find ClearSkin AI on Google Play
        </div>

        <div
          style={{
            color: "rgba(255,255,255,0.75)",
            fontSize: 21,
            marginTop: 14,
            textAlign: "center",
          }}
        >
          Search: ClearSkin AI
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export const MyComposition = () => (
  <Composition
    id="MyComp"
    component={MyComponent}
    durationInFrames={450}
    fps={FPS}
    width={1080}
    height={1920}
  />
);
