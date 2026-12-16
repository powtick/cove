// Squirrel uses the system trust store. It only sees an already checked, local ZIP and never learns a hub address.
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import { pipeline } from "node:stream/promises";
import { DESKTOP_ZIP } from "@cove/backend/ops";
import { runDetached } from "../shared/detached";

export async function openUpdateFeed(path: string, size: number) {
  const host = "127.0.0.1";
  const route = `/${randomUUID()}`;
  const asset = `${route}/${DESKTOP_ZIP}`;
  let authority: string;
  let next: "feed" | "zip" | "done" = "feed";
  const server = createServer((req, res) => {
    if (req.method === "GET" && req.headers.host === authority) {
      if (next === "feed" && req.url === route) {
        next = "zip";
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ url: `http://${authority}${asset}` }));
        return;
      }
      if (next === "zip" && req.url === asset) {
        next = "done";
        res.writeHead(200, { "content-type": "application/zip", "content-length": size, "cache-control": "no-store" });
        runDetached("update_feed", pipeline(createReadStream(path), res));
        return;
      }
    }
    res.writeHead(404).end();
  });
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      server.off("error", reject);
      server.on("error", close);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    close();
    throw new Error("No loopback update address");
  }
  authority = `${host}:${address.port}`;
  return { url: `http://${authority}${route}`, close };
}
