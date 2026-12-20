// Loader hook used only by offscreen.test.ts: Node resolves `gifenc` through
// its CommonJS `main`, but the ESM build ships the named exports used by
// `src/offscreen.ts` (Vite resolves `module`). Redirect to the ESM bundle.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === "gifenc") {
    return {
      url: new URL("../node_modules/gifenc/dist/gifenc.esm.js", import.meta.url).href,
      shortCircuit: true,
    }
  }
  return nextResolve(specifier, context)
}
