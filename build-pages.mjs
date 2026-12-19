import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fs.realpathSync(path.dirname(fileURLToPath(import.meta.url)));
const output = path.resolve(root, 'dist');
// Verify the exact resolved target before replacing generated files on Windows.
if (path.dirname(output) !== root || path.basename(output) !== 'dist') throw new Error('Unexpected build target.');
if (fs.existsSync(output)) {
  if (fs.realpathSync(output).toLowerCase() !== output.toLowerCase()) throw new Error('Refusing to replace a linked build target.');
  fs.rmSync(output, { recursive: true, force: true });
}
fs.mkdirSync(output, { recursive: true });
// Explicit allowlist: never deploy the repository, local database or credentials.
const files = ['index.html','styles.css','app.js','vt.js','llms.txt','README.md','service.mjs','server.mjs','server.test.mjs','pages-worker.mjs','d1-store.mjs','pages.test.mjs','schema.sql'];
for (const name of files) {
  let source = fs.readFileSync(path.join(root, name === 'README.md' ? 'PUBLIC_README.md' : name), 'utf8');
  if (name === 'index.html') source = source.replace('<a href="server.mjs" target="_blank" rel="noopener">Storage & API</a>', '<a href="pages-worker.mjs" target="_blank" rel="noopener">Hosted API</a><a href="d1-store.mjs" target="_blank" rel="noopener">D1 storage</a>');
  fs.writeFileSync(path.join(output, name), source);
}
fs.writeFileSync(path.join(output, '_worker.js'), fs.readFileSync(path.join(root, 'pages-worker.mjs')));
fs.writeFileSync(path.join(output, '_routes.json'), JSON.stringify({ version: 1, include: ['/', '/index.html', '/r/*', '/_vt', '/llms.txt', '/api/*'], exclude: [] }));
fs.writeFileSync(path.join(output, '_headers'), `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'
  Cache-Control: no-cache
`);
console.log(`Pages files prepared in ${output}`);
