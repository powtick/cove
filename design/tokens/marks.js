// @ts-check
/**
 * Drawn marks shared by both clients: the agent logos, the platform logos and the Cove logo.
 *
 * Agent logos are each agent's own mark in its own colors: the one place where color is not a
 * state (design/foundations.md §Icons and marks). Sources: Claude from simple-icons (CC0); the OpenAI
 * mark (Codex) and the Antigravity arch (agy) from their sites' icons, Antigravity's soft multi-color
 * fill simplified to one gradient. They are trademarks of their owners, shown only to say which
 * agent runs a session. A plain shell gets a neutral terminal icon.
 *
 * `mono` draws every logo in the current color, for comparison in the dev panel.
 */

/** @typedef {"claude" | "codex" | "agy" | "shell"} Agent */

/**
 * @typedef {object} Logo
 * @property {string} viewBox
 * @property {{ d: string, brand: "currentColor" | "gradient" | string }[]} [fills]
 *   filled shapes; `brand` is the fill in brand mode: a color, the theme's text color, or the gradient
 * @property {string[]} [strokes]  line drawing on a 24 grid, round caps, in the current color
 * @property {{ x1: number, y1: number, x2: number, y2: number, stops: [number, string][] }} [gradient]
 *   in the logo's own coordinates
 */

/** @type {Record<Agent, Logo>} */
export const AGENT_LOGOS = {
  claude: {
    viewBox: "0 0 24 24",
    fills: [
      {
        d: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
        brand: "#D97757",
      },
    ],
  },
  codex: {
    // OpenAI's mark is black on light and white on dark: it follows the text color.
    viewBox: "29.5 30 121 120",
    fills: [
      {
        d: "M75.91 73.628V62.232c0-.96.36-1.68 1.199-2.16l22.912-13.194c3.119-1.8 6.838-2.639 10.676-2.639 14.394 0 23.511 11.157 23.511 23.032 0 .839 0 1.799-.12 2.758l-23.752-13.914c-1.439-.84-2.879-.84-4.318 0L75.91 73.627Zm53.499 44.383v-27.23c0-1.68-.72-2.88-2.159-3.719L97.142 69.55l9.836-5.638c.839-.48 1.559-.48 2.399 0l22.912 13.195c6.598 3.839 11.035 11.995 11.035 19.912 0 9.116-5.397 17.513-13.915 20.992v.001Zm-60.577-23.99-9.836-5.758c-.84-.48-1.2-1.2-1.2-2.16v-26.39c0-12.834 9.837-22.55 23.152-22.55 5.039 0 9.716 1.679 13.676 4.678L70.993 55.516c-1.44.84-2.16 2.039-2.16 3.719v34.787-.002Zm21.173 12.234L75.91 98.339V81.546l14.095-7.917 14.094 7.917v16.793l-14.094 7.916Zm9.056 36.467c-5.038 0-9.716-1.68-13.675-4.678l23.631-13.676c1.439-.839 2.159-2.038 2.159-3.718V85.863l9.956 5.757c.84.48 1.2 1.2 1.2 2.16v26.389c0 12.835-9.957 22.552-23.27 22.552v.001Zm-28.43-26.75L47.72 102.778c-6.599-3.84-11.036-11.996-11.036-19.913 0-9.236 5.518-17.513 14.034-20.992v27.35c0 1.68.72 2.879 2.16 3.718l29.989 17.393-9.837 5.638c-.84.48-1.56.48-2.399 0Zm-1.318 19.673c-13.555 0-23.512-10.196-23.512-22.792 0-.959.12-1.919.24-2.879l23.63 13.675c1.44.84 2.88.84 4.32 0l30.108-17.392v11.395c0 .96-.361 1.68-1.2 2.16l-22.912 13.194c-3.119 1.8-6.837 2.639-10.675 2.639Zm29.748 14.274c14.515 0 26.63-10.316 29.39-23.991 13.434-3.479 22.071-16.074 22.071-28.91 0-8.396-3.598-16.553-10.076-22.43.6-2.52.96-5.039.96-7.557 0-17.153-13.915-29.99-29.989-29.99-3.239 0-6.358.48-9.477 1.56-5.398-5.278-12.835-8.637-20.992-8.637-14.515 0-26.63 10.316-29.39 23.991-13.434 3.48-22.07 16.074-22.07 28.91 0 8.396 3.598 16.553 10.075 22.431-.6 2.519-.96 5.038-.96 7.556 0 17.154 13.915 29.989 29.99 29.989 3.238 0 6.357-.479 9.476-1.559 5.397 5.278 12.835 8.637 20.992 8.637Z",
        brand: "currentColor",
      },
    ],
  },
  agy: {
    viewBox: "9.9 11 92 92",
    fills: [
      {
        d: "M89.6992 93.695C94.3659 97.195 101.366 94.8617 94.9492 88.445C75.6992 69.7783 79.7825 18.445 55.8659 18.445C31.9492 18.445 36.0325 69.7783 16.7825 88.445C9.78251 95.445 17.3658 97.195 22.0325 93.695C40.1159 81.445 38.9492 59.8617 55.8659 59.8617C72.7825 59.8617 71.6159 81.445 89.6992 93.695Z",
        brand: "gradient",
      },
    ],
    gradient: {
      x1: 86,
      y1: 20,
      x2: 30,
      y2: 96,
      stops: [
        [0, "#FC413D"],
        [0.3, "#FBBC04"],
        [0.62, "#749BFF"],
        [1, "#3186FF"],
      ],
    },
  },
  shell: {
    viewBox: "0 0 24 24",
    strokes: ["M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", "m7 11 2-2-2-2", "M11 13h4"],
  },
};

/** Stroke width of line logos (shell) on their 24 grid. */
export const LOGO_STROKE = 2;

/**
 * SVG inside a mark's viewBox. Inline marks need distinct gradient ids within a page.
 * @param {Logo} logo @param {string} gradientId @param {boolean} [mono]
 */
export function markSvg(logo, gradientId, mono = false) {
  const g = logo.gradient;
  const defs =
    g && !mono
      ? `<defs><linearGradient id="${gradientId}" gradientUnits="userSpaceOnUse" x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}">${g.stops.map(([o, c]) => `<stop offset="${o}" stop-color="${c}"/>`).join("")}</linearGradient></defs>`
      : "";
  const fill = (/** @type {string} */ brand) => (mono || brand === "currentColor" ? "currentColor" : brand === "gradient" ? `url(#${gradientId})` : brand);
  const fills = (logo.fills ?? []).map((f) => `<path d="${f.d}" fill="${fill(f.brand)}"/>`).join("");
  const strokes = logo.strokes
    ? `<g fill="none" stroke="currentColor" stroke-width="${LOGO_STROKE}" stroke-linecap="round" stroke-linejoin="round">${logo.strokes.map((d) => `<path d="${d}"/>`).join("")}</g>`
    : "";
  return defs + fills + strokes;
}

/**
 * The Cove logo, option D "a narrow-mouthed cove": an almost closed ring open at the upper right,
 * with a dot in the middle (design/foundations.md §Brand). 24 × 24 grid.
 */
export const LOGO = {
  appIcon: { background: "linear-gradient(#2A2D33, #0F1114)", color: "#FFFFFF" },
  ring: "M19.13 8.37A8 8 0 1 1 15.63 4.87",
  ringWidth: 2.4,
  dot: { cx: 12, cy: 12, r: 2.6 },
};

/** @typedef {"macos" | "ios" | "ipados" | "linux" | "windows"} Platform */

/**
 * Platform logos for a device's main icon in the device module (design/modules.md §4): one-colour, drawn in
 * the current colour like the line icons around them. From Phosphor Icons 2.1.1, regular weight (MIT,
 * https://phosphoricons.com): AppleLogo for macOS, iOS and iPadOS (the device's name tells them apart),
 * LinuxLogo, WindowsLogo (ready for when there is a Windows client). Each is one filled path on a 256 × 256 grid.
 * @type {{ viewBox: string, logos: Record<"apple" | "linux" | "windows", string>, of: Record<Platform, "apple" | "linux" | "windows"> }}
 */
export const PLATFORM_LOGOS = {
  viewBox: "0 0 256 256",
  logos: {
    apple:
      "M223.3,169.59a8.07,8.07,0,0,0-2.8-3.4C203.53,154.53,200,134.64,200,120c0-17.67,13.47-33.06,21.5-40.67a8,8,0,0,0,0-11.62C208.82,55.74,187.82,48,168,48a72.2,72.2,0,0,0-40,12.13,71.56,71.56,0,0,0-90.71,9.09A74.63,74.63,0,0,0,16,123.4a127.06,127.06,0,0,0,40.14,89.73A39.8,39.8,0,0,0,83.59,224h87.68a39.84,39.84,0,0,0,29.12-12.57,125,125,0,0,0,17.82-24.6C225.23,174,224.33,172,223.3,169.59Zm-34.63,30.94a23.76,23.76,0,0,1-17.4,7.47H83.59a23.82,23.82,0,0,1-16.44-6.51A111.14,111.14,0,0,1,32,123,58.5,58.5,0,0,1,48.65,80.47,54.81,54.81,0,0,1,88,64h.78A55.45,55.45,0,0,1,123,76.28a8,8,0,0,0,10,0A55.44,55.44,0,0,1,168,64a70.64,70.64,0,0,1,36,10.35c-13,14.52-20,30.47-20,45.65,0,23.77,7.64,42.73,22.18,55.3A105.82,105.82,0,0,1,188.67,200.53ZM128.23,30A40,40,0,0,1,167,0h1a8,8,0,0,1,0,16h-1a24,24,0,0,0-23.24,18,8,8,0,1,1-15.5-4Z",
    linux:
      "M229,214.25A8,8,0,0,1,217.76,213C216.39,211.27,184,169.86,184,88A56,56,0,0,0,72,88c0,81.86-32.37,123.27-33.75,125a8,8,0,0,1-12.51-10c.15-.2,7.69-9.9,15.13-28.74C47.77,156.8,56,127.64,56,88a72,72,0,0,1,144,0c0,39.64,8.23,68.8,15.13,86.28,7.48,18.94,15.06,28.64,15.14,28.74A8,8,0,0,1,229,214.25ZM100,88a12,12,0,1,0,12,12A12,12,0,0,0,100,88Zm68,12a12,12,0,1,0-12,12A12,12,0,0,0,168,100ZM99.58,128.84a8,8,0,0,0-7.15,14.31l32,16a7.94,7.94,0,0,0,7.15,0l32-16a8,8,0,0,0-7.16-14.31L128,143.05ZM128,176a54.07,54.07,0,0,0-47,28.11,8,8,0,1,0,14,7.78,37.35,37.35,0,0,1,66,0,8,8,0,0,0,14-7.78A54.07,54.07,0,0,0,128,176Z",
    windows:
      "M208,136H128a8,8,0,0,0-8,8v57.45a8,8,0,0,0,6.57,7.88l80,14.54A7.61,7.61,0,0,0,208,224a8,8,0,0,0,8-8V144A8,8,0,0,0,208,136Zm-8,70.41-64-11.63V152h64ZM96,136H32a8,8,0,0,0-8,8v40a8,8,0,0,0,6.57,7.87l64,11.64a8.54,8.54,0,0,0,1.43.13,8,8,0,0,0,8-8V144A8,8,0,0,0,96,136Zm-8,50.05-48-8.73V152H88ZM213.13,33.86a8,8,0,0,0-6.56-1.73l-80,14.55A8,8,0,0,0,120,54.55V112a8,8,0,0,0,8,8h80a8,8,0,0,0,8-8V40A8,8,0,0,0,213.13,33.86ZM200,104H136V61.22l64-11.63ZM101.13,54.22a8,8,0,0,0-6.56-1.73l-64,11.64A8,8,0,0,0,24,72v40a8,8,0,0,0,8,8H96a8,8,0,0,0,8-8V60.36A8,8,0,0,0,101.13,54.22ZM88,104H40V78.68L88,70Z",
  },
  of: { macos: "apple", ios: "apple", ipados: "apple", linux: "linux", windows: "windows" },
};

/**
 * Hardware marks for device rows in the session list (design/components.md §1): line drawings on the 24 × 24 grid and
 * stroke of the Lucide icons around them, in the current colour. `hardwareOf` (design/fixtures/navigation.js) picks
 * one; the iPhone draws the matching SF Symbols (`laptopcomputer`, `macmini`, `macstudio`, `server.rack`,
 * `desktopcomputer`). Each part is a stroked path (with its own stroke width when it has one) or a filled dot.
 * @type {{ viewBox: string, stroke: number, marks: Record<import("../fixtures/navigation.js").Hardware, ({ d: string, width?: number } | { dot: [number, number, number] })[]> }}
 */
export const HARDWARE_MARKS = {
  viewBox: "0 0 24 24",
  stroke: 1.8,
  marks: {
    laptop: [
      { d: "M3.5 16.75V5.9c0-.95.68-1.65 1.62-1.65h13.76c.94 0 1.62.7 1.62 1.65v10.85M1.5 17.25h21l-.85 1.36c-.35.57-1 .89-1.68.89H4.03a1.97 1.97 0 0 1-1.68-.89z" },
      { d: "M10.25 5.05h3.5", width: 1.15 },
    ],
    mini: [
      { d: "M2.25 12.7v3.34c0 1.07.87 1.96 1.94 1.96h15.62a1.95 1.95 0 0 0 1.94-1.96V12.7L19.6 7.3A2 2 0 0 0 17.73 6H6.27A2 2 0 0 0 4.4 7.3z" },
      { d: "M2.6 12.15h18.8", width: 1.55 },
      { dot: [18.25, 15.1, 0.94] },
    ],
    studio: [
      { d: "M5 5h14a2.5 2.5 0 0 1 2.5 2.5v8.1a2.5 2.5 0 0 1-2.5 2.5H5a2.5 2.5 0 0 1-2.5-2.5V7.5A2.5 2.5 0 0 1 5 5z" },
      { d: "M5.8 19.9h12.4M2.8 9h18.4M6 13.55h1m2.3 0h1", width: 1.5 },
      { dot: [17.8, 13.55, 0.98] },
    ],
    server: [
      {
        d: "M4.35 3.4h15.3a1.9 1.9 0 0 1 1.9 1.9v3.3a1.9 1.9 0 0 1-1.9 1.9H4.35a1.9 1.9 0 0 1-1.9-1.9V5.3a1.9 1.9 0 0 1 1.9-1.9zM4.35 13.5h15.3a1.9 1.9 0 0 1 1.9 1.9v3.3a1.9 1.9 0 0 1-1.9 1.9H4.35a1.9 1.9 0 0 1-1.9-1.9v-3.3a1.9 1.9 0 0 1 1.9-1.9z",
      },
      { d: "M13.8 6.95h3.9m-3.9 10.1h3.9", width: 1.62 },
      { dot: [6.4, 6.95, 1.02] },
      { dot: [6.4, 17.05, 1.02] },
    ],
    desktop: [{ d: "M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM8 21h8M12 17v4" }],
  },
};

/** The automation module and all references to it use the same calendar and hands. */
export const AUTOMATION_MARK = {
  rect: { x: 3, y: 4, width: 18, height: 17.5, rx: 3 },
  path: "M8 2v4M16 2v4M12 9.2v4l2.8 1.7",
  stroke: 1.75,
};
