export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context)
  } catch (error) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      !/\.[a-zA-Z0-9]+$/.test(specifier)
    ) {
      try {
        return await nextResolve(`${specifier}.ts`, context)
      } catch {
        // cai no erro original
      }
    }
    throw error
  }
}
