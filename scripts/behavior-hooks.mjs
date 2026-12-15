// Exercise the real HTTP client against an isolated loopback Runtime and synthetic model.
export function resolve(specifier, context, nextResolve) {
  if (context.parentURL?.endsWith('/lib/index.js') && ['./runtime.js', '@oh-my-pi/pi-ai'].includes(specifier)) {
    return { shortCircuit: true, url: new URL('../scripts/behavior-runtime-fixture.mjs', context.parentURL).href }
  }
  return nextResolve(specifier, context)
}