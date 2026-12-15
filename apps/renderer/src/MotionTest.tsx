
import React from "react";
import { AbsoluteFill, Composition, Video, staticFile } from "remotion";

const MotionTest: React.FC = () => {
  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      <Video
        src={staticFile("footage/selected/Pexels-6446140.mp4")}
        muted
        playbackRate={1}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "contain",
        }}
      />
    </AbsoluteFill>
  );
};

export const MotionTestComposition = () => (
  <Composition
    id="MotionTest"
    component={MotionTest}
    durationInFrames={240}
    fps={25}
    width={1080}
    height={1920}
  />
);
