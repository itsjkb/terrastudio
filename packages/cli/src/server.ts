import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getBundledAssetPaths } from "@terrastudio/data";
import { build as esbuild } from "esbuild";

export interface FaultResponse {
  status: number;
  body?: string;
  contentType?: string;
}

export interface LoopbackServerOptions {
  width: number;
  height: number;
  background: "theme" | "transparent";
  /** Optional local PMTiles archive path served with RFC 7233 HTTP Range (206) at /tiles/basemap.pmtiles. */
  pmtilesPath?: string;
  faultInjector?: (pathname: string) => FaultResponse | null;
  onRequest?: (pathname: string) => void;
}

export interface LoopbackAssetServer {
  readonly origin: string;
  readonly port: number;
  close(): Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".geojson": "application/json; charset=utf-8",
  ".pbf": "application/x-protobuf",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
};

export { MIME_TYPES };

let cachedDriverBundle: string | null = null;
let cachedPreviewBundle: string | null = null;
const cachedStaticFiles = new Map<string, Buffer>();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function findUp(startDir: string, relativeTarget: string): string {
  let dir = path.resolve(startDir);
  for (;;) {
    const candidate = path.join(dir, relativeTarget);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(`Could not locate "${relativeTarget}" upward from "${startDir}"`);
    }
    dir = parent;
  }
}

async function getDriverCaptureBundle(): Promise<string> {
  if (cachedDriverBundle) return cachedDriverBundle;

  // L4: Always bundle from built dist/ so browser and Node run the exact same compiled code
  const driverPkgDir = findUp(__dirname, path.join("node_modules", "@terrastudio", "driver"));
  const jsEntry = path.join(driverPkgDir, "dist", "capture-page.js");
  if (!fs.existsSync(jsEntry)) {
    throw new Error(
      `Missing built @terrastudio/driver bundle at "${jsEntry}". Run \`npm run build\` first.`,
    );
  }

  const result = await esbuild({
    entryPoints: [jsEntry],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    external: ["maplibre-gl"],
  });

  if (!result.outputFiles || result.outputFiles.length === 0) {
    throw new Error("Failed to bundle @terrastudio/driver capture page");
  }
  cachedDriverBundle = result.outputFiles[0].text;
  return cachedDriverBundle;
}

export async function getDriverPreviewBundle(): Promise<string> {
  if (cachedPreviewBundle) return cachedPreviewBundle;

  const driverPkgDir = findUp(__dirname, path.join("node_modules", "@terrastudio", "driver"));
  const jsEntry = path.join(driverPkgDir, "dist", "preview-page.js");
  if (!fs.existsSync(jsEntry)) {
    throw new Error(
      `Missing built @terrastudio/driver preview bundle at "${jsEntry}". Run \`npm run build\` first.`,
    );
  }

  const result = await esbuild({
    entryPoints: [jsEntry],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    external: ["maplibre-gl"],
  });

  if (!result.outputFiles || result.outputFiles.length === 0) {
    throw new Error("Failed to bundle @terrastudio/driver preview page");
  }
  cachedPreviewBundle = result.outputFiles[0].text;
  return cachedPreviewBundle;
}

export function getPreviewUiCssPath(): string {
  const driverPkgDir = findUp(__dirname, path.join("node_modules", "@terrastudio", "driver"));
  return path.join(driverPkgDir, "src", "preview-ui.css");
}

export function getMapLibreDistDir(): string {
  return findUp(__dirname, path.join("node_modules", "maplibre-gl", "dist"));
}

export function readCachedFile(filePath: string): Buffer | null {
  const cached = cachedStaticFiles.get(filePath);
  if (cached) return cached;
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
  const buf = fs.readFileSync(filePath);
  cachedStaticFiles.set(filePath, buf);
  return buf;
}

/**
 * Serve a local PMTiles file with RFC 7233 HTTP Range (206 Partial Content) support.
 */
export function serveRangeFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  cacheHeader: string,
): void {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }

  const size = stat.size;
  const etag = `"${size}-${Math.floor(stat.mtimeMs)}"`;
  const rangeHeader = req.headers.range;
  const isHead = req.method === "HEAD";

  if (!rangeHeader) {
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Content-Length": String(size),
      ETag: etag,
      "Cache-Control": cacheHeader,
    });
    if (isHead) {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match || (match[1] === "" && match[2] === "")) {
    res.writeHead(416, { "Content-Range": `bytes */${size}` });
    res.end("Invalid Range");
    return;
  }

  let start: number;
  let end: number;
  if (match[1] === "") {
    const suffix = Number.parseInt(match[2], 10);
    if (!Number.isFinite(suffix) || suffix <= 0) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      res.end("Invalid Range");
      return;
    }
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number.parseInt(match[1], 10);
    end = match[2] === "" ? size - 1 : Math.min(size - 1, Number.parseInt(match[2], 10));
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || start > end) {
    res.writeHead(416, { "Content-Range": `bytes */${size}` });
    res.end("Range Not Satisfiable");
    return;
  }

  const chunkLength = end - start + 1;
  res.writeHead(206, {
    "Content-Type": "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Content-Range": `bytes ${start}-${end}/${size}`,
    "Content-Length": String(chunkLength),
    ETag: etag,
    "Cache-Control": cacheHeader,
  });

  if (isHead) {
    res.end();
    return;
  }

  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(chunkLength);
    fs.readSync(fd, buf, 0, chunkLength, start);
    res.end(buf);
  } finally {
    fs.closeSync(fd);
  }
}

function renderCaptureHtml(opts: LoopbackServerOptions): string {
  const bgStyle = opts.background === "transparent" ? "transparent" : "#000000";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>TerraStudio Capture</title>
  <link rel="stylesheet" href="/assets/fonts/fonts.css" />
  <link rel="stylesheet" href="/vendor/maplibre-gl.css" />
  <style>
    html, body {
      margin: 0;
      padding: 0;
      width: ${opts.width}px;
      height: ${opts.height}px;
      overflow: hidden;
      background: ${bgStyle};
    }
    #stage {
      position: relative;
      width: ${opts.width}px;
      height: ${opts.height}px;
      overflow: hidden;
      background: ${bgStyle};
    }
    #map {
      position: absolute;
      inset: 0;
      width: ${opts.width}px;
      height: ${opts.height}px;
      background: ${bgStyle};
    }
    #overlays {
      position: absolute;
      inset: 0;
      width: ${opts.width}px;
      height: ${opts.height}px;
      overflow: hidden;
      pointer-events: none;
    }
  </style>
</head>
<body>
  <div id="stage">
    <div id="map"></div>
    <div id="overlays"></div>
  </div>
  <script src="/vendor/maplibre-gl.js"></script>
  <script type="module" src="/driver/capture-page.js"></script>
</body>
</html>`;
}

export async function startLoopbackAssetServer(
  options: LoopbackServerOptions,
): Promise<LoopbackAssetServer> {
  const assetsDir = path.resolve(getBundledAssetPaths().assetsDir);
  const maplibreDistDir = getMapLibreDistDir();
  const driverBundle = await getDriverCaptureBundle();
  const indexHtml = renderCaptureHtml(options);
  const cacheHeader = options.faultInjector ? "no-store" : "public, max-age=3600";

  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? "/";
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(rawUrl, "http://127.0.0.1").pathname);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("Bad request");
      return;
    }

    options.onRequest?.(pathname);

    if (options.faultInjector) {
      const fault = options.faultInjector(pathname);
      if (fault) {
        res.writeHead(fault.status, {
          "Content-Type": fault.contentType ?? "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(fault.body ?? `Injected fault ${fault.status} for ${pathname}`);
        return;
      }
    }

    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(indexHtml);
      return;
    }

    if (pathname === "/driver/capture-page.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": cacheHeader,
      });
      res.end(driverBundle);
      return;
    }

    if (pathname === "/tiles/basemap.pmtiles") {
      if (!options.pmtilesPath) {
        res.writeHead(404);
        res.end("No PMTiles archive configured");
        return;
      }
      serveRangeFile(req, res, options.pmtilesPath, cacheHeader);
      return;
    }

    if (pathname === "/vendor/maplibre-gl.js" || pathname === "/vendor/maplibre-gl.css") {
      const fileName = path.basename(pathname);
      const filePath = path.join(maplibreDistDir, fileName);
      const buf = readCachedFile(filePath);
      if (!buf) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
        "Cache-Control": cacheHeader,
      });
      res.end(buf);
      return;
    }

    if (pathname.startsWith("/assets/")) {
      const rel = pathname.slice("/assets/".length);
      const target = path.resolve(assetsDir, rel);
      if (!target.startsWith(assetsDir + path.sep) && target !== assetsDir) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      const buf = readCachedFile(target);
      if (!buf) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
        "Cache-Control": cacheHeader,
      });
      res.end(buf);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind loopback asset server");
  }

  return {
    origin: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
