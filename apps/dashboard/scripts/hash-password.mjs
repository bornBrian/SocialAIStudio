/**
 * Generates a scrypt password hash for DASHBOARD_AUTH_HASH.
 *
 *   node apps/dashboard/scripts/hash-password.mjs
 *
 * The password is read from the terminal with echo disabled. It is never
 * written to disk and never printed. Only the hash is printed.
 */
import { createInterface } from "node:readline";
import { hashPassword } from "../server/auth.mjs";

async function readSecret(prompt) {
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8").trim();
  }

  process.stdout.write(prompt);
  const wasRaw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.setEncoding("utf8");

  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\u0003") {
          cleanup();
          reject(new Error("Cancelled."));
          return;
        }
        if (char === "\r" || char === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (char === "\u007f") {
          value = value.slice(0, -1);
          continue;
        }
        value += char;
      }
    };
    const cleanup = () => {
      process.stdin.setRawMode(Boolean(wasRaw));
      process.stdin.pause();
      process.stdin.removeListener("data", onData);
    };
    process.stdin.on("data", onData);
  });
}

const password = await readSecret("Dashboard password (12+ characters): ");
const repeat = await readSecret("Repeat password: ");

if (password !== repeat) {
  console.error("The passwords do not match.");
  process.exit(1);
}

try {
  console.log("");
  console.log("Add this line to the server environment (never commit it):");
  console.log(`DASHBOARD_AUTH_HASH=${await hashPassword(password)}`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
