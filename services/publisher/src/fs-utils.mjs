import path from "node:path";
import { rename, writeFile, mkdir } from "node:fs/promises";

/** Writes JSON through a temporary file so a crash cannot leave half a file. */
export async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, file);
}
