import { createServer } from 'node:net'

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => {
        if (typeof address === 'object' && address !== null) resolve(address.port)
        else reject(new Error('no port'))
      })
    })
  })
}

const BOOT_ATTEMPTS = 3

/** Only a bind conflict on the port selected for this first boot is retryable. */
export async function bootOnFreePort(
  boot: (port: number) => Promise<void>,
  pickPort: () => Promise<number> = freePort,
): Promise<void> {
  for (let attempt = 1; attempt <= BOOT_ATTEMPTS; attempt++) {
    const port = await pickPort()
    try {
      await boot(port)
      return
    } catch (error) {
      const bindError = `Error: listen EADDRINUSE: address already in use 127.0.0.1:${port}`
      const occupied = error instanceof Error && error.message.startsWith('dsh 提前退出（')
        && error.message.split('\n').some(line => line.trim() === bindError)
      if (!occupied || attempt === BOOT_ATTEMPTS) throw error
      console.error(`[e2e] dsh 首次启动的端口 ${port} 已被占用，换端口重试（${attempt}/${BOOT_ATTEMPTS - 1}）`)
    }
  }
}
