import fs from 'node:fs';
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
      logProgress: true,
      // Let the OS assign a free port so the render does not depend on
      // any fixed port being available on the host.
      viteBasePort: 0,
      viteServerOptions: { strictPort: false },
      puppeteer: {
        args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-setuid-sandbox'],
      },
      projectSettings: {exporter: {name: '@revideo/core/wasm'}},
    },
  });
  console.log(`Rendered video to ${file}`);

  // Validate the output file exists and is non-empty before reporting success.
  if (!fs.existsSync(file)) {
    throw new Error('Rendered file not found: ' + file);
  }
  const stat = fs.statSync(file);
  if (stat.size === 0) {
    throw new Error('Rendered file is empty: ' + file);
  }
  console.log('Validated output: ' + file + ' (' + stat.size + ' bytes)');
}

render().catch((error) => {
  console.error(error);
  process.exit(1);
});