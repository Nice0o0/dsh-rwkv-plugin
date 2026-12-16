// Only cache confirmed tolerant-match misses. Re-reading a file is not evidence
// of a content change. DSH still owns authorization and write-time version checks.
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'

interface Target { readonly targetKey?: string; readonly displayPath: string }
interface Reader {
  resolve(path: string, options: { cwd?: string; signal?: AbortSignal }): Promise<Target>
  readText(target: Target, signal?: AbortSignal): Promise<string>
}
const digest = (s: string) => createHash('sha256').update(s).digest('hex')

export class EditMissGuard {
  private readonly sessions = new Map<string, Map<string, string>>()
  private readonly reader: () => Reader | undefined

  constructor(reader: () => unknown) {
    this.reader = reader as () => Reader | undefined
  }

  clear(session: string): void {
    this.sessions.delete(session)
  }

  remember(session: string | undefined, target: Target, before: string, old: string): void {
    if (!session || !target.targetKey) return
    const misses = this.sessions.get(session) ?? new Map<string, string>()
    const key = digest(old) + digest(target.targetKey)
    misses.delete(key)
    misses.set(key, digest(before))
    if (misses.size > 32) misses.delete(misses.keys().next().value!)
    this.sessions.delete(session)
    this.sessions.set(session, misses)
    if (this.sessions.size > 512) this.sessions.delete(this.sessions.keys().next().value!)
  }

  async unchanged(session: string, args: Record<string, unknown>, cwd?: string, signal?: AbortSignal): Promise<boolean> {
    const misses = this.sessions.get(session)
    const { file_path: path, old_string: old, new_string: replacement } = args
    if (!misses || typeof path !== 'string' || !path || (!cwd && !isAbsolute(path)) ||
        typeof old !== 'string' || !old || typeof replacement !== 'string' || args.replace_all === true) return false
    const prefix = digest(old)
    if (![...misses.keys()].some(key => key.startsWith(prefix))) return false
    try {
      const fs = this.reader()
      if (!fs) return false
      const target = await fs.resolve(path, { cwd, signal })
      if (!target.targetKey) return false
      const key = prefix + digest(target.targetKey)
      const previous = misses.get(key)
      if (!previous) return false
      const current = await fs.readText(target, signal)
      signal?.throwIfAborted()
      if (previous === digest(current)) return true
      if (misses.get(key) === previous) misses.delete(key)
    } catch {
      signal?.throwIfAborted()
      // Let the regular tool report missing files, permissions or transient errors.
    }
    return false
  }
}
