import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PathPolicy } from "../../src/node/fs/policy.js";
import { AttachmentStager } from "../../src/node/launcher/attachments.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { hubAt } from "./helpers.js";

test("tool files use the verified attachment reader, send a clean leaf only and can be discarded", async () => {
  const homeDir = await mkdtemp(join(tmpdir(), "plugin-input-"));
  try {
    const nodeDir = join(homeDir, ".cove", "node");
    const policy = new PathPolicy({ homeDir, nodeDir, platform: "linux" });
    const paths = createNodePaths(nodeDir);
    const uploads: URL[] = [];
    const bodies: Buffer[] = [];
    const hub = hubAt({
      async download() {
        throw new Error("unexpected download");
      },
      async upload(req) {
        const url = new URL(req.url);
        uploads.push(url);
        const chunks: Uint8Array[] = [];
        for await (const chunk of req.body) chunks.push(chunk);
        bodies.push(Buffer.concat(chunks));
        return { ok: true, status: 200, body: JSON.stringify({ name: url.searchParams.get("name"), size: req.size, kind: "file", ref: "opaque", mime: "application/pdf" }) };
      },
    });
    const stager = new AttachmentStager({ paths, hub });
    const name = "资料\n.pdf";
    const bytes = Buffer.from("%PDF-1.7\n\0");
    const source = join(homeDir, name);
    await writeFile(source, bytes);
    await mkdir(nodeDir, { recursive: true });
    const credential = join(nodeDir, "credential");
    await writeFile(credential, "private");
    for (const bad of [join(homeDir, "missing"), homeDir, credential]) {
      expect((await stager.upload(policy, bad, "batch")).ok).toBe(false);
    }
    expect(uploads).toHaveLength(0);
    expect((await stager.upload(policy, source, "batch")).ok).toBe(true);
    expect(uploads[0]?.pathname).toBe("/node/files/uploads");
    expect(uploads[0]?.searchParams.get("name")).toBe("资料_.pdf");
    expect(uploads[0]?.searchParams.get("transfer")).toBe("batch");
    expect(bodies[0]).toEqual(bytes);
    await stager.cancelTransfer("batch");
    expect(uploads[1]?.searchParams.get("discard")).toBe("batch");
    expect(bodies[1]?.length).toBe(0);
  } finally {
    await rm(homeDir, { recursive: true, force: true });
  }
});
