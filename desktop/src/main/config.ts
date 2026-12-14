// The one place in the main process that reads the environment (docs/architecture/checks.md).

/** Where the renderer is served while electron-vite runs the dev server; unset in a packaged app. */
export const RENDERER_DEV_URL = process.env.ELECTRON_RENDERER_URL;
