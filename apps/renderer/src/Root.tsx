import { MyComposition } from "./Composition";
import { MotionTestComposition } from "./MotionTest";
import { FootballStoryComposition } from "./FootballStory";

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <MyComposition />
      <MotionTestComposition />
      <FootballStoryComposition />
    </>
  );
};
