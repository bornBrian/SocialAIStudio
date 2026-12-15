import test from "node:test";
import assert from "node:assert/strict";

import { drawText } from "./draw-text.mjs";

test("drawText adds scene-local fade and enable expressions", () => {
  const filter = drawText("C:/tmp/headline.txt", {
    size: 64,
    x: 100,
    y: 800,
    color: "white",
    font: "C:/Windows/Fonts/segoeuib.ttf",
    alpha: "min(if(lt(t,0.28),t/0.28,1),if(gt(t,5.4),max(0,(5.6-t)/0.2),1))",
    enable: "between(t,0,5.6)",
  });

  assert.match(filter, /alpha='min\(if\(lt\(t,0\.28\),t\/0\.28,1\)/);
  assert.match(filter, /enable='between\(t,0,5\.6\)'/);
});

test("drawText stays static when no timing options are supplied", () => {
  const filter = drawText("C:/tmp/headline.txt", {
    size: 64,
    x: 100,
    y: 800,
    color: "white",
    font: "C:/Windows/Fonts/segoeuib.ttf",
  });

  assert.equal(filter.includes("alpha="), false);
  assert.equal(filter.includes("enable="), false);
});
