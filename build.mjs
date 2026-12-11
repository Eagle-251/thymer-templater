// Builds dist/plugin.js: src/plugin.js with Knap (and its dayjs dependency) embedded as a
// source string. The plugin compiles that string with new Function() the first time a
// template is rendered, so the engine costs nothing at app startup.
//
//   npm run build
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const version = (pkg) => JSON.parse(readFileSync(`node_modules/${pkg}/package.json`, 'utf8')).version;
const knapVersion = version('knap');
const dayjsVersion = version('dayjs');

const bundle = await build({
  stdin: { contents: "export { createEngine, standardFilters } from 'knap';", resolveDir: process.cwd(), loader: 'js' },
  bundle: true, minify: true, format: 'iife', globalName: 'Knap', write: false, legalComments: 'none',
});
const knap = bundle.outputFiles[0].text.trim() + '\nreturn Knap;';

const src = readFileSync('src/plugin.js', 'utf8');
const marker = '/*__KNAP_SOURCE__*/ null';
if (!src.includes(marker)) throw new Error('src/plugin.js is missing the Knap placeholder');

const banner = `/*! Templater for Thymer. Embeds Knap ${knapVersion} (MIT, Obsidian) and dayjs ${dayjsVersion} (MIT, iamkun). See THIRD_PARTY_NOTICES.md. */\n`;
const out = banner + src.replace(marker, JSON.stringify(knap));

// Sanity checks: the result parses, and the embedded engine renders.
new Function('AppPlugin', out + '\nreturn Plugin;')(class {});
const K = new Function(knap)();
const probe = await K.createEngine({ filters: K.standardFilters }).renderOrThrow('{{ d | date:"dddd" }}', { variables: { d: '2026-12-11' } });
if (probe !== 'Friday') throw new Error('embedded Knap failed its smoke test: ' + probe);

mkdirSync('dist', { recursive: true });
writeFileSync('dist/plugin.js', out);
console.log(`dist/plugin.js: ${(out.length / 1024).toFixed(1)} KiB (Knap ${knapVersion}, dayjs ${dayjsVersion})`);
