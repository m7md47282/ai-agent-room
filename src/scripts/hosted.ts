/**
 * Runs the hosted handler (api/proxy.ts) on this computer, using the rewrites
 * in vercel.json, so the online version can be tested without deploying it.
 *
 * Usage: PORT=8099 tsx src/scripts/hosted.ts
 */

import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { config } from "../config.js";
import handler from "../../api/proxy.js";

const { rewrites } = JSON.parse(readFileSync(join(config.projectRoot, "vercel.json"), "utf8")) as {
  rewrites: { source: string; destination: string }[];
};
const TYPES: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webp": "image/webp", ".png": "image/png", ".glb": "model/gltf-binary",
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const rule = rewrites.find(({ source }) =>
    source.endsWith("/:path*") ? url.pathname.startsWith(source.slice(0, -6)) : url.pathname === source);
  const target = rule?.destination ?? url.pathname;

  if (!target.startsWith("/api/proxy")) {
    const file = join(config.projectRoot, "public", target);
    if (target.includes("..") || !existsSync(file)) return void res.writeHead(404).end();
    return void res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "text/plain" }).end(readFileSync(file));
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const path = decodeURIComponent(target.split("path=")[1]!.replace(/:path\*$/, rule!.source.endsWith("*") ? url.pathname.slice(rule!.source.length - 6) : ""));
  const request = Object.assign(req, {
    query: { ...Object.fromEntries(url.searchParams), path },
    body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined,
  });
  request.headers["x-real-ip"] = "127.0.0.1";
  const reply = Object.assign(res, {
    status(code: number) { res.statusCode = code; return reply; },
    json(body: unknown) { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body)); return reply; },
    send(body: Buffer) { res.end(body); return reply; },
  });
  await handler(request, reply);
}).listen(Number(process.env.PORT ?? 8099), "127.0.0.1");
