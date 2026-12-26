import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  computeKeyframes,
  createClock,
  type PreviewInfo,
  type ResolvedScene,
  TerraStudioError,
} from "@terrastudio/core";
import { getBundledAssetPaths } from "@terrastudio/data";
import type { PreviewSceneConfig } from "@terrastudio/driver";
import { buildSceneCaptureStyles } from "./capture.js";
import {
  getDriverPreviewBundle,
  getMapLibreDistDir,
  getPreviewUiCssPath,
  MIME_TYPES,
  readCachedFile,
  serveRangeFile,
} from "./server.js";

export interface PreviewServerHandle {
  readonly info: PreviewInfo;
  readonly url: string;
  readonly host: "127.0.0.1";
  readonly port: number;
  close(): Promise<void>;
}

/**
 * Validate `--port <n>` for `terrastudio preview`: integer in [0, 65535] (default 0 = ephemeral).
 */
export function parsePreviewPort(raw?: string): number {
  if (raw === undefined) return 0;
  if (!/^\d+$/.test(raw.trim())) {
    throw new TerraStudioError(
      "USAGE_INVALID",
      `Invalid --port value "${raw}"; expected an integer in [0, 65535].`,
      { exitCode: 2, hint: "Pass an integer port such as --port 4173 or --port 0 for ephemeral." },
    );
  }
  const port = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new TerraStudioError(
      "USAGE_INVALID",
      `Invalid --port value "${raw}"; must be in [0, 65535].`,
      { exitCode: 2 },
    );
  }
  return port;
}

/**
 * Serialize JSON with `<` escaped as `\u003c` as defense-in-depth against script breakout.
 */
function safeJsonStringify(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/**
 * Static bare HTML shell with ZERO inline scene strings (XSS-safe per #12/#16 & reviewer #6).
 */
const PREVIEW_INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>TerraStudio Preview</title>
  <link rel="stylesheet" href="/assets/fonts/fonts.css" />
  <link rel="stylesheet" href="/vendor/maplibre-gl.css" />
  <link rel="stylesheet" href="/driver/preview-ui.css" />
</head>
<body>
  <div id="preview-root"></div>
  <script src="/vendor/maplibre-gl.js"></script>
  <script src="/driver/preview-page.js"></script>
</body>
</html>`;

function isAllowedLoopbackHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const h = hostHeader.trim().toLowerCase();
  if (h === `127.0.0.1:${port}` || h === `localhost:${port}`) return true;
  if (port === 80 && (h === "127.0.0.1" || h === "localhost")) return true;
  return false;
}

/**
 * Start the minimal local loopback preview server for `terrastudio preview`:
 * - Strictly bound to 127.0.0.1
 * - Strict Host header allowlist (blocks DNS rebinding)
 * - Zero CORS headers
 * - Allowlisted routes only: /, /preview.json, /frame?t=<seconds>, /driver/preview-page.js,
 *   /driver/preview-ui.css, /vendor/maplibre-gl.{js,css}, /assets/*, and optional /tiles/basemap.pmtiles
 */
export async function startPreviewServer(options: {
  resolved: ResolvedScene;
  port?: number;
  settleTimeoutMs?: number;
}): Promise<PreviewServerHandle> {
  const { resolved } = options;
  const requestedPort = options.port ?? 0;
  const settleTimeoutMs = options.settleTimeoutMs ?? 30_000;

  const assetsDir = path.resolve(getBundledAssetPaths().assetsDir);
  const maplibreDistDir = getMapLibreDistDir();
  const previewBundle = await getDriverPreviewBundle();
  const previewCssPath = getPreviewUiCssPath();
  if (!fs.existsSync(previewCssPath)) {
    throw new TerraStudioError(
      "RESOURCE_LOAD_FAILED",
      `Missing preview stylesheet at "${previewCssPath}".`,
    );
  }
  const previewCss = fs.readFileSync(previewCssPath, "utf8");

  const clock = createClock(resolved);
  const keyframes = computeKeyframes(resolved).map((k) => k.timeSeconds);

  let actualPort = requestedPort;
  let previewConfigJson = "";

  const server = http.createServer((req, res) => {
    // Reject DNS rebinding / non-loopback Host headers; emit ZERO CORS headers
    if (!isAllowedLoopbackHost(req.headers.host, actualPort)) {
      res.writeHead(403, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end("Forbidden: invalid Host header");
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, {
        "Content-Type": "text/plain; charset=utf-8",
        Allow: "GET, HEAD",
        "Cache-Control": "no-store",
      });
      res.end("Method Not Allowed");
      return;
    }

    const rawUrl = req.url ?? "/";
    let parsedUrl: URL;
    let pathname: string;
    try {
      parsedUrl = new URL(rawUrl, `http://127.0.0.1:${actualPort}`);
      pathname = decodeURIComponent(parsedUrl.pathname);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad request");
      return;
    }

    const isHead = req.method === "HEAD";

    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(isHead ? undefined : PREVIEW_INDEX_HTML);
      return;
    }

    if (pathname === "/preview.json") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(isHead ? undefined : previewConfigJson);
      return;
    }

    if (pathname === "/frame") {
      const rawT = parsedUrl.searchParams.get("t");
      if (rawT === null || rawT.trim() === "") {
        res.writeHead(400, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(isHead ? undefined : safeJsonStringify({ ok: false, error: 'Missing query parameter "t".' }));
        return;
      }
      const t = Number(rawT);
      if (!Number.isFinite(t) || t < 0 || t > resolved.canvas.durationSeconds) {
        res.writeHead(400, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(
          isHead
            ? undefined
            : safeJsonStringify({
                ok: false,
                code: "TIME_OUT_OF_RANGE",
                error: `Timestamp ${rawT} is outside [0, ${resolved.canvas.durationSeconds}].`,
              }),
        );
        return;
      }
      const frame = clock.seek(t);
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(isHead ? undefined : safeJsonStringify(frame));
      return;
    }

    if (pathname === "/driver/preview-page.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(isHead ? undefined : previewBundle);
      return;
    }

    if (pathname === "/driver/preview-ui.css") {
      res.writeHead(200, {
        "Content-Type": "text/css; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(isHead ? undefined : previewCss);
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
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(isHead ? undefined : buf);
      return;
    }

    if (pathname === "/tiles/basemap.pmtiles") {
      if (resolved.basemap.kind !== "pmtiles" || !resolved.basemap.resolvedPath) {
        res.writeHead(404);
        res.end("No PMTiles archive configured");
        return;
      }
      serveRangeFile(req, res, resolved.basemap.resolvedPath, "public, max-age=3600");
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
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(isHead ? undefined : buf);
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE" || err.code === "EACCES") {
        reject(
          new TerraStudioError(
            "OUTPUT_WRITE_FAILED",
            `Cannot bind preview server on 127.0.0.1:${requestedPort} (${err.code}): ${err.message}`,
            { hint: "Choose a free port with --port <n> or omit --port for an ephemeral port." },
          ),
        );
      } else {
        reject(
          new TerraStudioError(
            "OUTPUT_WRITE_FAILED",
            `Failed to start preview server on 127.0.0.1:${requestedPort}: ${err.message}`,
          ),
        );
      }
    };
    server.once("error", onError);
    server.listen(requestedPort, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    server.close();
    throw new TerraStudioError("OUTPUT_WRITE_FAILED", "Failed to determine preview server port.");
  }

  actualPort = addr.port;
  const origin = `http://127.0.0.1:${actualPort}`;
  const { initConfig } = buildSceneCaptureStyles(resolved, origin, settleTimeoutMs);

  const previewSceneConfig: PreviewSceneConfig = {
    id: resolved.id,
    ...(resolved.title !== undefined ? { title: resolved.title } : {}),
    fps: resolved.canvas.fps,
    durationSeconds: resolved.canvas.durationSeconds,
    frameCount: resolved.canvas.frameCount,
    keyframes,
    config: initConfig,
  };
  previewConfigJson = safeJsonStringify(previewSceneConfig);

  const info: PreviewInfo = {
    ok: true,
    id: resolved.id,
    url: `${origin}/`,
    host: "127.0.0.1",
    port: actualPort,
    preset: resolved.canvas.preset,
    width: resolved.canvas.width,
    height: resolved.canvas.height,
    fps: resolved.canvas.fps,
    durationSeconds: resolved.canvas.durationSeconds,
    frameCount: resolved.canvas.frameCount,
    keyframes,
  };

  let closed = false;
  const close = () =>
    new Promise<void>((resolve, reject) => {
      if (closed) {
        resolve();
        return;
      }
      closed = true;
      server.closeAllConnections?.();
      server.close((err) => (err ? reject(err) : resolve()));
    });

  return {
    info,
    url: info.url,
    host: "127.0.0.1",
    port: actualPort,
    close,
  };
}
