import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const upstream = 'deepseek-ai/deepseek-harness'
const repo = 'No-22-Github/dsh-rwkv-plugin'
const title = 'DSH 上游兼容性检查'
const rules = [
  ['系统提示词与预设', /^packages\/(?:core\/system-prompt\/src\/|preset\/[^/]+\/src\/|bundle\/[^/]+\/(?:presets\/)?[^/]+\.patch\.yml$|context\/[^/]+\/src\/|sandbox\/sandbox-policy\/src\/|session\/working-directory\/src\/)/],
  ['工具描述、参数与执行', /^packages\/(?:fs\/(?:tool-fs|tool-fs-search|fs-observation-policy)|shell\/tool-bash|web\/tool-web|core\/(?:tools|tool-registry-native)|spill\/[^/]+)\/src\//],
  ['模型接口、会话与辅助请求', /^packages\/(?:llm\/llm|core\/(?:agent|agent-loop|session|session-store)|experimental\/(?:auto-review|timeline)|session\/session-title[^/]*|compaction\/[^/]+|util\/brand)\/src\//],
  ['插件加载与设置界面', /^(?:packages\/(?:boot\/(?:app-boot|plugin-manager)|client\/ui-settings)|vendor\/(?:cordis|schemastery))\/src\//],
  ['构建与依赖', /^(?:package\.json|pnpm-(?:lock|workspace)\.yaml|tsconfig[^/]*\.json|scripts\/(?:build|compile-referenced-projects|client-build-environment|run-gates|parallelism)\.ts|\.github\/workflows\/(?:ci|release-publish)\.yml|(?:vendor\/(?:cordis|schemastery)|packages\/(?:core\/(?:session|session-store|tools)|llm\/llm|util\/brand))\/package\.json)$/],
]

function snapshot(tree) {
  const files = new Map()
  for (const row of tree.split('\0')) {
    if (!row) continue
    const tab = row.indexOf('\t')
    if (tab < 0) throw Error('Incomplete Git tree')
    const path = row.slice(tab + 1)
    const sha = row.slice(0, tab)
    if (/\.(test|spec)\.[jt]sx?$/.test(path)) continue
    const group = rules.find(([, pattern]) => pattern.test(path))?.[0]
    if (group) files.set(path, { group, sha })
  }
  if (!files.has('package.json')) throw Error('Missing DSH root manifest')
  return files
}

export function compare(before, after) {
  const a = snapshot(before)
  const b = snapshot(after)
  const changes = []
  for (const path of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const old = a.get(path), current = b.get(path)
    if (old?.sha === current?.sha) continue
    changes.push({ path, group: (current ?? old).group, before: old?.sha, after: current?.sha })
  }
  const key = createHash('sha256').update(JSON.stringify(changes)).digest('hex')
  return { changes, key }
}

function api(path, data, flags = []) {
  const input = data && JSON.stringify(data)
  const args = ['api', path, ...flags, ...(input ? ['--input', '-'] : [])]
  return JSON.parse(execFileSync('gh', args, { input, encoding: 'utf8', maxBuffer: 64 << 20 }))
}

function report(base, head, changes) {
  const url = 'https://github.com/' + upstream
  const lines = [
    '## DSH 兼容性检查',
    `[基线与上游对比](${url}/compare/${base}...${head}) · ${base.slice(0, 10)} → ${head.slice(0, 10)}`,
    '', `监控范围内有 ${changes.length} 个文件变化。检查按文件内容比较，需人工确认是否影响插件。`,
  ]
  for (const [group] of rules) {
    const rows = changes.filter(c => c.group === group)
    if (!rows.length) continue
    lines.push('', `### ${group}（${rows.length}）`)
    for (const { path, before, after } of rows.slice(0, 25)) {
      const safe = path.replace(/[^a-zA-Z0-9_./-]/g, '_').slice(0, 200)
      lines.push('- ' + (!before ? '新增' : !after ? '删除' : '修改') + ' `' + safe + '`')
    }
    if (rows.length > 25) lines.push('其余文件见上游对比链接。')
  }
  return lines.join('\n')
}

export function notify(call, body, key) {
  const marker = '<!-- dsh-watch:' + key + ' -->'
  const path = 'repos/' + repo + '/issues'
  const issues = call(path + '?state=all&creator=github-actions%5Bbot%5D&per_page=100', undefined, ['--paginate', '--slurp']).flat()
  const issue = issues.find(i => i.title === title && i.user.login === 'github-actions[bot]' && !i.pull_request)
  if (!issue) return call(path, { title, body: marker + '\n@No-22-Github\n\n' + body })
  const endpoint = path + '/' + issue.number
  const comments = call(endpoint + '/comments?per_page=100', undefined, ['--paginate', '--slurp']).flat()
  const latest = comments.filter(c => c.user.login === 'github-actions[bot]' && c.body.startsWith('<!-- dsh-watch:')).at(-1)
  if ((latest ?? issue).body.startsWith(marker)) return
  if (issue.state === 'closed') call(endpoint, { state: 'open' }, ['--method', 'PATCH'])
  return call(endpoint + '/comments', { body: marker + '\n@No-22-Github\n\n' + body })
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = readFileSync(new URL('./dsh-ref', import.meta.url), 'utf8').trim()
  if (!/^[a-f0-9]{40}$/.test(base)) throw Error('Invalid DSH commit')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-trees-'))
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 64 << 20 })
  git('init', '--bare', '-q')
  // Never check out or execute unreviewed upstream code in the notification job.
  git('fetch', '--depth=1', '--filter=blob:none', '--no-tags', 'https://github.com/' + upstream + '.git',
    base, 'refs/heads/master:refs/heads/dsh-master')
  const head = git('rev-parse', 'refs/heads/dsh-master').trim()
  const tree = sha => git('ls-tree', '-rz', '--format=%(objectname)%x09%(path)', sha)
  const { changes, key } = compare(tree(base), tree(head))
  const body = report(base, head, changes)
  console.log(body)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, body + '\n')
  if (changes.length && process.env.NOTIFY === 'true' && process.env.GITHUB_REPOSITORY === repo) {
    const result = notify(api, body, key)
    console.log(result?.html_url ?? 'Already notified')
  }
}
