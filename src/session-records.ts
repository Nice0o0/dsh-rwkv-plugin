// Plugin-record helpers across DSH releases.
//
// DSH 0.2.3-alpha.3 moved `appendPluginRecord` and `pluginRecordOf` out of
// `@deepseek-ai/dsh-session` into the new `@deepseek-ai/dsh-session-store`
// plugin package. Older DSH releases (through 0.2.2-rc.3, still used by the
// eval toolchain and teacher collection) only export them from
// `@deepseek-ai/dsh-session`. Resolve whichever the running host provides at
// runtime instead of a static import, so one plugin build works on both; the
// function signatures the plugin uses are unchanged.
//
// Keep the specifier dynamic: under a DSH source checkout run through tsx,
// tsx maps workspace imports through DSH's tsconfig `paths` to the same source
// module instance the host uses. A second copy of the package (for example a
// statically resolved lib build) makes the host Session fail the
// `instanceof`/private-brand check inside `appendPluginRecord`.

type AppendPluginRecord = (session: object, type: string, data: unknown) => unknown
type PluginRecordOf = (event: unknown) => { type: string; data: unknown } | undefined

interface RecordModule {
  readonly appendPluginRecord?: unknown
  readonly pluginRecordOf?: unknown
}

function usable(value: unknown): value is RecordModule {
  return typeof value === 'object' && value !== null
    && typeof (value as RecordModule).appendPluginRecord === 'function'
    && typeof (value as RecordModule).pluginRecordOf === 'function'
}

const RECORD_MODULES = ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session'] as const

async function loadRecords(): Promise<{ appendPluginRecord: AppendPluginRecord; pluginRecordOf: PluginRecordOf }> {
  for (const specifier of RECORD_MODULES) {
    try {
      const candidate = await import(specifier) as unknown as RecordModule
      if (usable(candidate)) {
        return {
          appendPluginRecord: candidate.appendPluginRecord as AppendPluginRecord,
          pluginRecordOf: candidate.pluginRecordOf as PluginRecordOf,
        }
      }
    } catch {
      // Package absent (older or newer host) or not loadable: try the next.
    }
  }
  throw new Error('dsh-rwkv-plugin: neither @deepseek-ai/dsh-session-store nor @deepseek-ai/dsh-session exports plugin-record helpers')
}

const records = await loadRecords()

/** Append one ignorable plugin record; see `appendPluginRecord` in the running DSH. */
export const appendPluginRecord: AppendPluginRecord = records.appendPluginRecord

/** Read one ignorable plugin record; see `pluginRecordOf` in the running DSH. */
export const pluginRecordOf: PluginRecordOf = records.pluginRecordOf
