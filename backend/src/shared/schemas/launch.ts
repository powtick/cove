// `~/.cove/node/launch/<session>.env.json`: the long-term keys a terminal host that writes startup
// environments must not see. The node writes it (0600); `cove exec` reads it and sets them before exec.
import * as z from "zod";

import { NODE_LOCAL_FORMAT_VERSION } from "../constants.js";

export const LaunchEnvFileSchema = z.object({
  format: z.literal(NODE_LOCAL_FORMAT_VERSION),
  scrub: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()),
});
export type LaunchEnvFile = z.infer<typeof LaunchEnvFileSchema>;
