// Vite bundles the renderer before the distribution package.json is staged.
// Advertise the same version in _cove/hello and initialize as app.getVersion().

import pkg from "../../package.json";

declare const COVE_BUILD_VERSION: string;
export const APP_VERSION: string = typeof COVE_BUILD_VERSION === "undefined" ? pkg.version : COVE_BUILD_VERSION;
