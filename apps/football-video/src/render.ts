import path from 'node:path';
import {renderVideo} from '@revideo/renderer';

async function render() {
  const name = process.env.OUT_NAME || 'film';
  const outDir = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : path.resolve('./output');
  console.log(`Rendering ${name}.mp4 -> ${outDir}`);
  const file = await renderVideo({
    projectFile: './src/project.ts',
    settings: {
      outFile: `${name}.mp4` as `${string}.mp4`,
      outDir,
      workers: Number(process.env.WORKERS || 1),
      logProgress: false,
      projectSettings: {exporter: {name: '@revideo/core/wasm'}},
    },
  });
  console.log(`Rendered video to ${file}`);
}

render().catch((error) => {
  console.error(error);
  process.exit(1);
});
