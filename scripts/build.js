// Joins src/ into one page: midigen.html, which opens in any browser, and the same
// page in dist/ for the desktop app. Also makes the script the plug-in runs.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const src = (f) => readFile(new URL(`../src/${f}`, import.meta.url), 'utf8');

// Joins modules, given in import order. Each keeps its own scope, so names can't clash.
async function join(files) {
  const parts = await Promise.all(files.map(async (f) => {
    const code = await src(`${f}.js`);
    const names = [...code.matchAll(/^export (?:const|let|(?:async )?function) ([\w$]+)/gm)].map((m) => m[1]);
    if (names.length !== (code.match(/^export /gm) ?? []).length) throw new Error(`${f}.js exports something the build can't name`);
    if (/^import \{[^}]* as /m.test(code)) throw new Error(`${f}.js renames an import, which the build can't join`);
    const body = code
      .replace(/^import (\{[^}]*\}) from '\.\/(\w+)\.js';$/gm, 'const $1 = $2Module;')
      .replace(/^export /gm, '');
    if (/^(import|export)\b/m.test(body)) throw new Error(`${f}.js has an import or export the build can't join`);
    return names.length ? `const ${f}Module = (() => {\n${body}\nreturn { ${names.join(', ')} };\n})();` : body;
  }));
  return parts.join('\n');
}

/** The script inside the Studio One plug-in, which runs it without a browser. */
export const buildPlugin = async () => `// Made from src/ by npm run build. Don't edit.\n${await join(['theory', 'presets', 'feel', 'shape', 'voicing', 'engine', 'midi', 'read', 'fix', 'report', 'tempo', 'suggest', 'create', 'fit', 'listen', 'accompany', 'mix', 'master', 'plugin'])}\nglobalThis.midigen = pluginModule;\n`;

export async function build() {
  const js = await join(['theory', 'presets', 'feel', 'shape', 'voicing', 'engine', 'midi', 'read', 'fix', 'report', 'tempo', 'suggest', 'create', 'listen', 'accompany', 'zip', 'audio', 'ui', 'fixpage', 'bandpage', 'app']);
  const font = await readFile(new URL('../src/font/schibsted-grotesk-latin-wght-normal.woff2', import.meta.url), 'base64');
  const css = (await src('style.css')).replace('/*FONT*/', `data:font/woff2;base64,${font}`);
  return (await src('page.html')).replace('/*CSS*/', () => `\n${css}`).replace('/*JS*/', () => js);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const page = await build();
  await mkdir(new URL('../dist/', import.meta.url), { recursive: true });
  for (const f of ['../midigen.html', '../dist/index.html']) await writeFile(new URL(f, import.meta.url), page);
  await writeFile(new URL('../plugin/src/midigen.js', import.meta.url), await buildPlugin());
}
