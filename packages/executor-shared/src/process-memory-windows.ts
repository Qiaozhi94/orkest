/**
 * F014 T014 Windows 分支（spec NFR-005 / Q-003 补充裁决；探针 T003：`spikes/member-memory-probe/README.md`「F014 T003 Windows」）。
 *
 * 一次 PowerShell 运行里读全部成员：从宿主 pid 下行，读每个进程 PEB 环境块里的 `ORKEST_MEMBER_MARK`，按标记对工作集求和，只输出 `{标记: 字节数}`（环境块其它内容与命令行不出脚本）。
 * 靠的是标记本身，不靠拉起时间或命令行——探针里那些信号都对不上（4 个成员同拍时间排序 7/20），标记 760/760 零认错。PEB 偏移是未公开结构：失效时读成「没有标记」，
 * 结果是「读不出」，不会认错进程。任一步失败都不写结论：非零退出、超时、解析失败一律「读不出」。外部命令经 `orkestRunner`（`ctx.subprocess`，#1）。
 * @module @qiaozhi/orkest-executor-shared/process-memory-windows
 */

/** 完整读取约 0.65 秒（探针 p50，约 330 进程）；超过这个时长按读不出。 */
export const WINDOWS_READ_TIMEOUT_MS = 10_000

const SCRIPT = String.raw`$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$hostPid = @@HOST@@
$all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,WorkingSetSize
$byParent = @{}
$byPid = @{}
foreach ($p in $all) {
  $byPid[[int]$p.ProcessId] = $p
  $k = [int]$p.ParentProcessId
  if (-not $byParent.ContainsKey($k)) { $byParent[$k] = New-Object System.Collections.ArrayList }
  [void]$byParent[$k].Add($p)
}
$tree = New-Object System.Collections.ArrayList
$queue = New-Object System.Collections.Queue
if ($byPid.ContainsKey($hostPid)) { $queue.Enqueue($byPid[$hostPid]) }
while ($queue.Count -gt 0) {
  $cur = $queue.Dequeue()
  foreach ($c in @($byParent[[int]$cur.ProcessId])) {
    if ($null -eq $c) { continue }
    if ($c.CreationDate -lt $cur.CreationDate) { continue }
    if ([int]$c.ProcessId -eq $PID) { continue }
    [void]$tree.Add($c); $queue.Enqueue($c)
  }
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class OrkestMemberMark {
  [StructLayout(LayoutKind.Sequential)] struct PBI { public IntPtr R1; public IntPtr Peb; public IntPtr R2a; public IntPtr R2b; public IntPtr Pid; public IntPtr R3; }
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int cls, ref PBI pbi, int len, out int ret);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadProcessMemory(IntPtr h, IntPtr addr, byte[] buf, IntPtr size, out IntPtr got);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  static byte[] Read(IntPtr h, IntPtr addr, int size) {
    var buf = new byte[size]; IntPtr got;
    if (!ReadProcessMemory(h, addr, buf, new IntPtr(size), out got)) throw new Exception("rpm");
    if (got.ToInt64() != size) { Array.Resize(ref buf, (int)got.ToInt64()); }
    return buf;
  }
  public static string Mark(int pid) {
    IntPtr h = OpenProcess(0x0410, false, pid);
    if (h == IntPtr.Zero) return null;
    try {
      var pbi = new PBI(); int ret;
      if (NtQueryInformationProcess(h, 0, ref pbi, Marshal.SizeOf(typeof(PBI)), out ret) != 0) return null;
      IntPtr pp = new IntPtr(BitConverter.ToInt64(Read(h, new IntPtr(pbi.Peb.ToInt64() + 0x20), 8), 0));
      IntPtr env = new IntPtr(BitConverter.ToInt64(Read(h, new IntPtr(pp.ToInt64() + 0x80), 8), 0));
      long size = BitConverter.ToInt64(Read(h, new IntPtr(pp.ToInt64() + 0x3F0), 8), 0);
      if (size <= 0 || size > 16 * 1024 * 1024) return null;
      string text = Encoding.Unicode.GetString(Read(h, env, (int)size));
      const string key = "ORKEST_MEMBER_MARK=";
      int at = text.StartsWith(key) ? 0 : text.IndexOf("\0" + key, StringComparison.Ordinal);
      if (at < 0) return null;
      int start = text.IndexOf('=', at) + 1;
      int end = text.IndexOf('\0', start);
      return end < 0 ? text.Substring(start) : text.Substring(start, end - start);
    } catch (Exception) { return null; } finally { CloseHandle(h); }
  }
}
'@
$sums = @{}
foreach ($p in $tree) {
  $mark = [OrkestMemberMark]::Mark([int]$p.ProcessId)
  if ($null -eq $mark) { continue }
  $sums[$mark] = [int64]$sums[$mark] + [int64]$p.WorkingSetSize
}
$sums | ConvertTo-Json -Compress
`

/** 拉起 PowerShell 的 argv（`-EncodedCommand`：UTF-16LE 的 base64，脚本不经 shell）。 */
export function windowsReaderArgv(hostPid: number): readonly string[] {
  const script = SCRIPT.replace('@@HOST@@', String(Math.trunc(hostPid)))
  return ['powershell.exe', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]
}

/** 解析输出；形状不对返回 `undefined`（读不出）。 */
export function parseWindowsReaderOutput(stdout: string): ReadonlyMap<string, number> | undefined {
  let parsed: unknown
  try { parsed = JSON.parse(stdout.trim()) } catch { return undefined }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const out = new Map<string, number>()
  for (const [mark, bytes] of Object.entries(parsed)) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return undefined
    out.set(mark, bytes)
  }
  return out
}

/** 跑一次外部命令（生产：`orkestRunner.run`）。 */
export type WindowsReaderExec = (argv: readonly string[], timeoutMs: number) => Promise<{ readonly exitCode: number | null; readonly stdout: string }>

export interface WindowsMemoryDeps {
  readonly exec: WindowsReaderExec
  readonly hostPid?: number
  readonly now?: () => number
  /** 一次刷新结束（运行时页重读）。 */
  readonly onRefreshed?: () => void
  readonly cacheMs: number
}

/**
 * `rssOf` 是同步的，外部命令约 0.65 秒，所以读缓存、后台刷新：全部成员共用一次运行，同一时刻最多一次；第一次读返回 `undefined`（读不出），刷新完经 `onRefreshed` 通知。
 */
export class WindowsMemoryReader {
  readonly #deps: WindowsMemoryDeps
  #snapshot: ReadonlyMap<string, number> | undefined
  #at: number | undefined
  #running = false

  constructor(deps: WindowsMemoryDeps) {
    this.#deps = deps
  }

  read(mark: string): number | undefined {
    const now = (this.#deps.now ?? Date.now)()
    if (!this.#running && (this.#at === undefined || now - this.#at >= this.#deps.cacheMs)) void this.#refresh(now)
    return this.#snapshot?.get(mark)
  }

  async #refresh(now: number): Promise<void> {
    this.#running = true
    let next: ReadonlyMap<string, number> | undefined
    try {
      const r = await this.#deps.exec(windowsReaderArgv(this.#deps.hostPid ?? process.pid), WINDOWS_READ_TIMEOUT_MS)
      next = r.exitCode === 0 ? parseWindowsReaderOutput(r.stdout) : undefined
    } catch { next = undefined }
    this.#snapshot = next
    this.#at = now
    this.#running = false
    this.#deps.onRefreshed?.()
  }
}
