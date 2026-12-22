import { build } from 'esbuild'
import { readFile, writeFile, copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('.', import.meta.url))
const out = process.argv[2]
const target = join(out, 'index.html')
const html = await readFile(target, 'utf8')
const page = html
  .replace('</head>', '  <link rel="stylesheet" href="/friends.css">\n  <script type="module" src="/friends.js"></script>\n</head>')
  .replace('<h1>DeepChat</h1>', '<h1>DeepChat</h1>\n      <button id="openFriends" type="button" class="link" aria-controls="friendPanel">好友</button>')
  .replace('</main>', '</main>\n  <section id="friendPanel" aria-label="好友私聊" hidden></section>')
if (!page.includes('id="openFriends"') || !page.includes('id="friendPanel"')) throw new Error('Missing friend entry')
await writeFile(target, page)
await copyFile(join(root, 'screen.css'), join(out, 'friends.css'))
const notices = await Promise.all(['curves', 'hashes', 'ciphers'].map(async name =>
  '@noble/' + name + '\n' + await readFile(join(root, 'node_modules/@noble', name, 'LICENSE'), 'utf8')))
await build({
  absWorkingDir: root, entryPoints: ['screen.js'], outfile: join(out, 'friends.js'),
  bundle: true, format: 'esm', platform: 'browser', target: 'chrome93',
  minify: true, sourcemap: false, legalComments: 'inline',
  banner: { js: '/*!\n' + notices.join('\n') + '\n*/' }
})
