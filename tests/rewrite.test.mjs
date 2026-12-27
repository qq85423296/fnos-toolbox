import assert from 'node:assert/strict'
import test from 'node:test'
import { rewriteHtml, rewriteJavaScript } from '../app/scripts/lib/rewrite.mjs'

const testPort = 18991
const prefix = `/app/fn-port-relay/p/${testPort}`

test('重写 JS 静态裸导入、from 导入、导出和动态导入', () => {
  const source = [
    'import "/src/styles/layout.css";',
    "import '/src/styles/global.css';",
    'import App from "/src/App.tsx";',
    'export { default } from "/src/shared.js";',
    'const load = () => import("/src/lazy.js");',
    `import "${prefix}/src/already.js";`,
    'import "//cdn.example.com/external.js";',
    'import "./relative.js";',
  ].join('\n')
  const rewritten = rewriteJavaScript(source, prefix)
  assert.ok(rewritten.includes(`import "${prefix}/src/styles/layout.css"`))
  assert.ok(rewritten.includes(`import '${prefix}/src/styles/global.css'`))
  assert.ok(rewritten.includes(`from "${prefix}/src/App.tsx"`))
  assert.ok(rewritten.includes(`from "${prefix}/src/shared.js"`))
  assert.ok(rewritten.includes(`import("${prefix}/src/lazy.js")`))
  assert.ok(rewritten.includes(`import "${prefix}/src/already.js"`))
  assert.ok(!rewritten.includes(`${prefix}${prefix}`))
  assert.ok(rewritten.includes('import "//cdn.example.com/external.js"'))
  assert.ok(rewritten.includes('import "./relative.js"'))
})

test('重写 HTML 内联模块中的根路径导入，但不改 JSON 脚本', () => {
  const source = `<!doctype html><html><head>
    <script type="module">import { inject } from "/@react-refresh"; import "/src/styles/layout.css";</script>
    <script type="application/json">{"example":"import '/not-a-module.js'"}</script>
    <script type="module" src="/src/main.tsx"></script>
  </head><body></body></html>`
  const rewritten = rewriteHtml(source, prefix)
  assert.ok(rewritten.includes(`from "${prefix}/@react-refresh"`))
  assert.ok(rewritten.includes(`import "${prefix}/src/styles/layout.css"`))
  assert.ok(rewritten.includes(`src="${prefix}/src/main.tsx"`))
  assert.ok(rewritten.includes('{"example":"import \'/not-a-module.js\'"}'))
})
