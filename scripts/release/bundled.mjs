// electron-vite already bundled every dependency. Tell electron-builder to skip
// both rebuilding and collecting node_modules from the parent Bun workspace.
export function beforeBuild() {
  return false;
}
