// Render the same Lucide symbol used in the renderer for system notification attachments.
import { Zap } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
export const automationSymbol = (size: number, strokeWidth: number, color: string) => renderToStaticMarkup(createElement(Zap, { size, strokeWidth, color }));
