// Revideo 0.11 always adds Chromium's --single-process flag. That flag crashes
// headless Chrome on Windows ("Navigating frame was detached"), so we pass
// --no-sandbox/--disable-gpu there instead. Runs automatically after npm install.
const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '..', 'node_modules', '@revideo', 'renderer', 'lib', 'server', 'render-video.js');
if (!fs.existsSync(file)) process.exit(0);
let source = fs.readFileSync(file, 'utf8');
const old = "    if (!args.includes('--single-process')) {\n        args.push('--single-process');\n    }";
const patched = "    if (process.platform === 'win32') {\n        for (const flag of ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-setuid-sandbox']) {\n            if (!args.includes(flag)) args.push(flag);\n        }\n    } else if (!args.includes('--single-process')) {\n        args.push('--single-process');\n    }";
if (source.includes(patched)) {
  console.log('renderer already patched');
} else if (source.includes(old)) {
  fs.writeFileSync(file, source.replace(old, patched));
  console.log('renderer patched for Windows');
} else {
  console.log('renderer patch target not found (new version?)');
}
