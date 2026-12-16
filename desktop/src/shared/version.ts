// Vite bundles the renderer before the distribution package.json is staged.
// Advertise the same version in _cove/hello and initialize as app.getVersion().

import pkg from "../../package.json";

declare const COVE_BUILD_VERSION: string;
declare const COVE_UPDATES: boolean;
export const UPDATES_ENABLED = typeof COVE_UPDATES !== "undefined" && COVE_UPDATES;
export const APP_VERSION: string = typeof COVE_BUILD_VERSION === "undefined" ? pkg.version : COVE_BUILD_VERSION;
