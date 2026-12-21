// Joins src/ into one page: midigen.html, which opens in any browser, and the same
// page in dist/ for the desktop app.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const src = (f) => readFile(new URL(`../src/${f}`, import.meta.url), 'utf8');

export async function build() {
  // In import order. Each file keeps its own scope, so names can't clash.
  const files = ['theory', 'presets', 'feel', 'shape', 'engine', 'midi', 'read', 'fix', 'zip', 'audio', 'ui', 'fixpage', 'app'];
  const parts = await Promise.all(files.map(async (f) => {
    const code = await src(`${f}.js`);
    const names = [...code.matchAll(/^export (?:const|let|(?:async )?function) ([\w$]+)/gm)].map((m) => m[1]);
    if (names.length !== (code.match(/^export /gm) ?? []).length) throw new Error(`${f}.js exports something the build can't name`);
    const body = code
      .replace(/^import (\{[^}]*\}) from '\.\/(\w+)\.js';$/gm, 'const $1 = $2Module;')
      .replace(/^export /gm, '');
    if (/^(import|export)\b/m.test(body)) throw new Error(`${f}.js has an import or export the build can't join`);
    return names.length ? `const ${f}Module = (() => {\n${body}\nreturn { ${names.join(', ')} };\n})();` : body;
  }));
  const font = await readFile(new URL('../src/font/schibsted-grotesk-latin-wght-normal.woff2', import.meta.url), 'base64');
  const css = (await src('style.css')).replace('/*FONT*/', `data:font/woff2;base64,${font}`);
  return (await src('page.html')).replace('/*CSS*/', () => `\n${css}`).replace('/*JS*/', () => parts.join('\n'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const page = await build();
  await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
  for (const f of ['../midigen.html', '../dist/index.html']) await writeFile(new URL(f, import.meta.url), page);
}
