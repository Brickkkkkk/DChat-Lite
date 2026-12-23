import { build } from 'esbuild'
import { readFile, writeFile, copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mailboxAddress } from './session.js'

// A distributor may select one public endpoint. Never include the rest of
// the build environment, a user's session, or a pre-authorized invitation.
const preset = process.env.DEEPCHAT_DEFAULT_SERVICE || ''
const service = preset ? mailboxAddress(preset) : ''
const root = fileURLToPath(new URL('.', import.meta.url))
const out = process.argv[2]
const target = join(out, 'index.html')
const html = await readFile(target, 'utf8')
const page = html
  .replace('</head>', '  <link rel="stylesheet" href="/friends.css">\n  <script type="module" src="/friends.js"></script>\n</head>')
  .replace('<h1>DeepChat</h1>', '<h1>DeepChat</h1>\n      <button id="openFriends" type="button" class="link" aria-controls="friendPanel">会话</button>')
  .replace('</main>', '</main>\n  <section id="friendPanel" aria-label="会话与好友" hidden></section>')
if (!page.includes('id="openFriends"') || !page.includes('id="friendPanel"')) throw new Error('Missing friend entry')
await writeFile(target, page)
await copyFile(join(root, 'screen.css'), join(out, 'friends.css'))
const notices = await Promise.all(['curves', 'hashes', 'ciphers'].map(async name =>
  '@noble/' + name + '\n' + await readFile(join(root, 'node_modules/@noble', name, 'LICENSE'), 'utf8')))
await build({
  absWorkingDir: root, entryPoints: ['screen.js'], outfile: join(out, 'friends.js'),
  bundle: true, format: 'esm', platform: 'browser', target: 'chrome93',
  define: { __DEEPCHAT_DEFAULT_SERVICE__: JSON.stringify(service) },
  minify: true, sourcemap: false, legalComments: 'inline',
  banner: { js: '/*!\n' + notices.join('\n') + '\n*/' }
})
