import { zodToJsonSchema } from "zod-to-json-schema";
import { SceneV0Base } from "./schema.js";

export const SCENE_JSON_SCHEMA_ID = "https://terrastudio.dev/schemas/scene-v0.1.schema.json";

type JsonObject = Record<string, unknown>;

function isRecord(v: unknown): v is JsonObject {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Recursively strengthen Zod `.refine()` fields that zod-to-json-schema cannot infer
 * into portable JSON Schema Draft-07 constraints (zero regex lookaheads).
 */
function enrichConstraints(node: unknown, keyPath: readonly string[] = []): void {
  if (Array.isArray(node)) {
    for (const item of node) enrichConstraints(item, keyPath);
    return;
  }
  if (!isRecord(node)) return;

  // LocalAssetPath: trace.source.path (geojson) -> non-empty string with no "://"
  if (
    keyPath[keyPath.length - 1] === "path" &&
    node.type === "string" &&
    node.minLength === 1 &&
    node.not === undefined
  ) {
    node.not = { pattern: "://" };
    node.description = "Scene-relative or absolute local filesystem path (no URI schemes).";
  }

  // BasemapRef: tiles.basemap -> cache:<slug> OR non-empty local path without "://" or "cache:"
  if (
    keyPath[keyPath.length - 1] === "basemap" &&
    node.type === "string" &&
    node.minLength === 1 &&
    node.oneOf === undefined
  ) {
    delete node.minLength;
    node.oneOf = [
      {
        type: "string",
        pattern: "^cache:[a-zA-Z0-9_-]+$",
      },
      {
        type: "string",
        minLength: 1,
        not: { pattern: "^cache:|://" },
      },
    ];
    node.description =
      "Optional local Protomaps PMTiles path (relative to scene file or absolute) or cache:<slug> key (no URI schemes).";
  }

  // RegionRef object form: must have at least one of "iso" or "alias"
  if (
    node.type === "object" &&
    isRecord(node.properties) &&
    "iso" in node.properties &&
    "alias" in node.properties &&
    "adminLevel" in node.properties &&
    node.anyOf === undefined
  ) {
    node.anyOf = [{ required: ["iso"] }, { required: ["alias"] }];
  }

  for (const [k, v] of Object.entries(node)) {
    enrichConstraints(v, [...keyPath, k]);
  }
}

/**
 * Generate the frozen TerraStudio Scene v0.1 JSON Schema (Draft-07) directly from
 * the authoritative §6.1 `SceneV0Base` Zod schema.
 */
export function getSceneJsonSchema(): Record<string, unknown> {
  const generated = zodToJsonSchema(SceneV0Base, {
    target: "jsonSchema7",
    $refStrategy: "none",
    errorMessages: false,
  }) as Record<string, unknown>;

  enrichConstraints(generated);

  // Build deterministic top-level key ordering
  const { $schema: _ignoredSchema, ...rest } = generated;
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    $id: SCENE_JSON_SCHEMA_ID,
    title: "TerraStudio Scene v0.1",
    description:
      "Frozen JSON Schema (schemaVersion 0.1) generated from @terrastudio/core SceneV0 Zod schema. Note: cross-field temporal, zoom, antimeridian, and asset-existence rules are enforced by `terrastudio validate`.",
    ...rest,
  };
}
