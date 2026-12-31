import { AUTOMATION_MARK } from "@design/tokens/marks.js";
import { createLucideIcon } from "lucide-react";

const { rect, path, stroke } = AUTOMATION_MARK;
export const Automation = createLucideIcon("Automation", [
  ["rect", { ...rect, strokeWidth: stroke, key: "frame" }],
  ["path", { d: path, strokeWidth: stroke, key: "hands" }],
]);
