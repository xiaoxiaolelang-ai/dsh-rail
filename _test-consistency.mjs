/**
 * 常量一致性自检。
 *
 * 这几处都曾经或可能"改了一边忘另一边"，而且**改错不会报错**：
 *   1. package.json 的 version      ↔ index.js 的 VERSION 常量（版本漂移）
 *   2. cordis.patch.yml 的行 name   ↔ 包名（不一致时加载器直接跳过这一行）
 *   3. dsh.bundle.patch 路径        ↔ 磁盘上真的有这个文件
 *   4. client.js 引用的宿主 CSS 表   ↔ 写死的三个 tagId（写错就整张样式表失效）
 *   5. package.json 的 files 列表   ↔ 真正要发的文件都在
 */
import assert from 'node:assert'
import { existsSync, readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const host = readFileSync('index.js', 'utf8')
const client = readFileSync('client.js', 'utf8')
const patch = readFileSync('cordis.patch.yml', 'utf8')

/* 0. DSH 兼容范围：已验证到 0.4.x，不能自动声称兼容未来破坏性版本 */
assert.strictEqual(pkg.engines?.dsh, '>=0.2.2-rc.1 <0.5.0-0', 'engines.dsh 应在验证 0.4.0-rc.1 后限定上限')

/* 1. version ↔ VERSION 常量 */
const versionConst = /const VERSION = '([^']+)'/.exec(host)
assert.ok(versionConst, 'index.js 里应声明 VERSION 常量')
assert.strictEqual(versionConst[1], pkg.version, `VERSION(${versionConst[1]}) 必须等于 package.json 的 version(${pkg.version})`)

/* 2. patch 行的 name ↔ 包名 */
const rowNames = [...patch.matchAll(/^\s*name:\s*'?([^'\n]+?)'?\s*$/gm)].map((m) => m[1].trim())
assert.ok(rowNames.length > 0, 'cordis.patch.yml 里应有一行的 name')
for (const rowName of rowNames) {
  assert.strictEqual(rowName, pkg.name, `patch 行的 name(${rowName}) 必须等于包名(${pkg.name})`)
}

/* 3. dsh.bundle.patch 指向真实文件 */
const patchPath = pkg.dsh?.bundle?.patch
assert.ok(typeof patchPath === 'string' && patchPath !== '', 'package.json 应声明 dsh.bundle.patch')
assert.ok(existsSync(patchPath.replace(/^\.\//, '')), `bundle patch 指向的文件不存在：${patchPath}`)

/* 4. 客户端引用的宿主 CSS tagId 必须与设计一致（写错即整张表失效） */
const expectedSheets = {
  SIDEBAR_SHEET: '@deepseek-ai/dsh-client-ui-sidebar/SidebarRoot.module.css',
  BROWSER_SHEET: '@deepseek-ai/dsh-client-ui-workspace/WorkspaceBrowser.module.css',
  ROWS_SHEET: '@deepseek-ai/dsh-client-ui-workspace/Rows.module.css',
}
for (const [key, expected] of Object.entries(expectedSheets)) {
  const found = new RegExp(`const ${key} = '([^']+)'`).exec(client)?.[1]
  assert.strictEqual(found, expected, `${key} 应为 ${expected}，实际 ${found}`)
}

/* 5. files 列表里的条目都存在（locale 目录按前缀放行） */
for (const entry of pkg.files ?? []) {
  if (entry.includes('*')) continue
  assert.ok(existsSync(entry), `package.json files 列了不存在的路径：${entry}`)
}

console.log(`OK   常量一致：${pkg.name}@${pkg.version} · VERSION ${versionConst[1]} · patch 行 ${rowNames.join('/')} · 3 个 CSS 表`)
