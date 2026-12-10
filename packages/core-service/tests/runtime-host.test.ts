/**
 * BUG-20261201001 —— 运行时所在的机器：目录选择只经选择器，界面写明「这是哪台机器上的目录」；WSL 下列出 Windows 盘的真实挂载点
 * （`/proc/mounts` 的 drvfs 行，不猜 `/mnt/<盘符>`）。挂载表与主机名一律注入，测试不依赖本机是不是 WSL。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { drvfsDrivesOf, runtimeHostOf } from '../src/project-paths.ts'
import { ProjectService } from '../src/project-service.ts'
import type { ProjectServiceDeps } from '../src/project-service.ts'

/** WSL2 实测的 `/proc/mounts` 片段：drvfs 走 9p + `aname=drvfs`，盘符反斜杠是八进制 `\134`。 */
const WSL2_MOUNTS = [
  'none /usr/lib/wsl/lib overlay rw,relatime,lowerdir=/gpu_lib_packaged:/gpu_lib_inbox,upperdir=/gpu_lib/rw/upper 0 0',
  'drivers /usr/lib/wsl/drivers 9p ro,nosuid,nodev,noatime,aname=drivers;fmask=222;dmask=222,cache=0x5,access=client,msize=65536,trans=fd,rfd=8,wfd=8 0 0',
  'D:\\134 /mnt/d 9p rw,noatime,aname=drvfs;path=D:\\;uid=1000;gid=1000;symlinkroot=/mnt/,cache=0x5,access=client,msize=65536,trans=fd,rfd=6,wfd=6 0 0',
  'C:\\134 /mnt/c 9p rw,noatime,aname=drvfs;path=C:\\;uid=1000;gid=1000;symlinkroot=/mnt/,cache=0x5,access=client,msize=65536,trans=fd,rfd=6,wfd=6 0 0',
  '/dev/sdc / ext4 rw,relatime,discard,errors=remount-ro,data=ordered 0 0',
].join('\n')

test('drvfs 挂载：WSL2 的 9p + aname=drvfs 取盘符与挂载点，按盘符排序；别的 9p（drivers）不算', () => {
  assert.deepEqual(drvfsDrivesOf(WSL2_MOUNTS), [{ letter: 'C', path: '/mnt/c' }, { letter: 'D', path: '/mnt/d' }])
})

test('drvfs 挂载：改过 automount 根（/windows）照挂载表走，不猜 /mnt；挂载点里的空格（\\040）还原；WSL1 的 drvfs 类型也认', () => {
  const mounts = [
    'C:\\134 /windows/c 9p rw,aname=drvfs;path=C:\\;uid=1000 0 0',
    'E:\\134 /media/my\\040disk drvfs rw,noatime,uid=1000 0 0',
    'c:\\134 /mnt/c-dup 9p rw,aname=drvfs;path=c:\\ 0 0',
  ].join('\n')
  assert.deepEqual(drvfsDrivesOf(mounts), [{ letter: 'C', path: '/windows/c' }, { letter: 'E', path: '/media/my disk' }])
})

test('drvfs 挂载：挂载源不是盘符时取选项里的 path=；没有 drvfs 行即空', () => {
  assert.deepEqual(drvfsDrivesOf('drvfs /mnt/z 9p rw,aname=drvfs;path=Z:\\;uid=1000 0 0'), [{ letter: 'Z', path: '/mnt/z' }])
  assert.deepEqual(drvfsDrivesOf('/dev/sda1 / ext4 rw 0 0\n'), [])
  assert.deepEqual(drvfsDrivesOf(''), [])
})

test('runtimeHostOf：WSL 下带发行版与盘；不在 WSL（如 lab 的原生 Linux）只有主机名、不读挂载表', () => {
  let reads = 0
  const read = (path: string): string | undefined => { reads++; return path === '/proc/mounts' ? WSL2_MOUNTS : undefined }
  assert.deepEqual(runtimeHostOf({ distro: 'Ubuntu-26.04' }, { hostname: () => 'dev-wsl', read }), {
    hostname: 'dev-wsl', wsl: { distro: 'Ubuntu-26.04' }, drives: [{ letter: 'C', path: '/mnt/c' }, { letter: 'D', path: '/mnt/d' }],
  })
  reads = 0
  assert.deepEqual(runtimeHostOf(null, { hostname: () => 'remote-lab', read }), { hostname: 'remote-lab', drives: [] })
  assert.equal(reads, 0)
  assert.deepEqual(runtimeHostOf({}, { hostname: () => 'h', read: () => undefined }), { hostname: 'h', wsl: {}, drives: [] })
})

test('ProjectService.runtimeHost：缺省按路径环境的 WSL 判定现取；可注入', async () => {
  const base = { store: undefined as never, now: () => '', inDispatchQueue: <T>(t: () => Promise<T>) => t() } satisfies Partial<ProjectServiceDeps>
  const lab = await new ProjectService({ ...base, pathEnv: { wsl: null, home: '/home/u' } }).runtimeHost()
  assert.equal(typeof lab.hostname, 'string')
  assert.ok(lab.hostname.length > 0)
  assert.equal(lab.wsl, undefined)
  assert.deepEqual(lab.drives, [])
  const injected = { hostname: 'dev-wsl', wsl: { distro: 'Ubuntu-26.04' }, drives: [] }
  assert.deepEqual(await new ProjectService({ ...base, runtimeHost: () => injected }).runtimeHost(), injected)
})
