import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getSceneJsonSchema } from "../src/json-schema.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..", "..");
const outPath = path.join(repoRoot, "schemas", "scene-v0.1.schema.json");

fs.mkdirSync(path.dirname(outPath), { recursive: true });
const schema = getSceneJsonSchema();
const json = JSON.stringify(schema, null, 2) + "\n";
fs.writeFileSync(outPath, json, "utf8");
process.stderr.write(`Wrote ${path.relative(repoRoot, outPath)} (${json.length} bytes)\n`);
