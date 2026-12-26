export const DATASET_VERSION = "natural-earth-10m-admin-0@5.1.1" as const;

export interface RegionMetadata {
  adm0A3: string;
  isoA2: string | null;
  isoA3: string | null;
  name: string;
  formalName: string | null;
  aliases: string[];
  bbox: [number, number, number, number];
  crossesAntimeridian: boolean;
  labelPoint: [number, number];
  centroid: [number, number];
}

export interface RegionIndexFile {
  datasetVersion: typeof DATASET_VERSION;
  sourceUrl: string;
  featureCount: number;
  features: RegionMetadata[];
}

export interface BundledAssetPaths {
  assetsDir: string;
  topoJsonPath: string;
  indexJsonPath: string;
  basemapDir: string;
  basemapLandPath: string;
  basemapBoundariesPath: string;
  basemapLabelsPath: string;
  fontsDir: string;
  glyphsDir: string;
}
