
import { Composition, useCurrentFrame, useVideoConfig } from "remotion";

const MyComponent: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const progress = frame / (fps * 5);

  return (
    <div
      style={{
        flex: 1,
        backgroundColor: "#101820",
        color: "white",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "center",
        fontFamily: "Arial, sans-serif",
      }}
    >
      <div
        style={{
          fontSize: 30,
          color: "#a8b5c4",
          letterSpacing: 5,
          marginBottom: 30,
        }}
      >
        BRI TECHNOLOGIES
      </div>

      <div
        style={{
          fontSize: 76,
          fontWeight: 800,
          textAlign: "center",
          lineHeight: 1.15,
          padding: 40,
        }}
      >
        YOUR SKIN.
        <br />
        YOUR PROGRESS.
      </div>

      <div
        style={{
          width: 420,
          height: 5,
          backgroundColor: "#34424f",
          marginTop: 45,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            height: "100%",
            width: `${progress * 100}%`,
            backgroundColor: "#ffffff",
          }}
        />
      </div>

      <div
        style={{
          position: "absolute",
          bottom: 110,
          fontSize: 25,
          color: "#a8b5c4",
          letterSpacing: 3,
        }}
      >
        CLOUD RENDER TEST
      </div>
    </div>
  );
};

export const MyComposition = () => {
  return (
    <Composition
      id="MyComp"
      component={MyComponent}
      durationInFrames={150}
      fps={30}
      width={720}
      height={1280}
    />
  );
};
