// Test-only module hooks: resolve extensionless TypeScript imports and swap the
// Supabase server client and Gmail connection for in-memory fakes.
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
const here = new URL('./', import.meta.url);
export async function resolve(specifier, context, next) {
  if (specifier.endsWith('?real')) return next(specifier, context);
  if (/^\.\.?\//.test(specifier) && context.parentURL?.startsWith('file:')) {
    const base = new URL(specifier, context.parentURL);
    const path = fileURLToPath(base);
    if (!existsSync(path) && existsSync(path + '.ts')) {
      const url = pathToFileURL(path + '.ts').href;
      if (url.endsWith('/lib/supabase/server.ts')) return { url: new URL('fake-server.mjs', here).href, shortCircuit: true };
      if (url.endsWith('/lib/gmail.ts') && !context.parentURL.endsWith('fake-gmail.mjs')) return { url: new URL('fake-gmail.mjs', here).href, shortCircuit: true };
      return { url, shortCircuit: true };
    }
  }
  return next(specifier, context);
}
