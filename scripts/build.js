// Joins src/ into one page, midigen.html, that opens by double-clicking.
import { readFile, writeFile } from 'node:fs/promises';

const src = (f) => readFile(new URL(`../src/${f}`, import.meta.url), 'utf8');

export async function build() {
  // In import order. Each file keeps its own scope, so names can't clash.
  const files = ['theory', 'presets', 'feel', 'engine', 'midi', 'zip', 'audio', 'app'];
  const parts = await Promise.all(files.map(async (f) => {
    const code = await src(`${f}.js`);
    const names = [...code.matchAll(/^export (?:const|let|function) (\w+)/gm)].map((m) => m[1]);
    const body = code
      .replace(/^import (\{[^}]*\}) from '\.\/(\w+)\.js';$/gm, 'const $1 = $2Module;')
      .replace(/^export /gm, '');
    if (/^(import|export)\b/m.test(body)) throw new Error(`${f}.js has an import or export the build can't join`);
    return names.length ? `const ${f}Module = (() => {\n${body}\nreturn { ${names.join(', ')} };\n})();` : body;
  }));
  const css = await src('style.css');
  return (await src('page.html')).replace('/*CSS*/', () => `\n${css}`).replace('/*JS*/', () => parts.join('\n'));
}

if (import.meta.url === `file://${process.argv[1]}`) await writeFile(new URL('../midigen.html', import.meta.url), await build());
