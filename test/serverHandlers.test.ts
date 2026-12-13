import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { loadNuxt, useNitro } from '@nuxt/kit'

// Nitro v3 only registers a handler without a route as a global middleware when it is marked as one
it('[nuxt-security] registers its request middlewares as global middleware', async() => {
  const nuxt = await loadNuxt({ cwd: fileURLToPath(new URL('./fixtures/basicAuth', import.meta.url)), ready: true })
  try {
    const middlewares = nuxt.options.serverHandlers.filter(handler => handler.handler.includes('/runtime/server/middleware/'))
    expect(middlewares.map(handler => basename(handler.handler))).toEqual(['requestSizeLimiter', 'corsHandler', 'allowedMethodsRestricter', 'rateLimiter', 'xssValidator', 'basicAuth'])
    for (const handler of middlewares) {
      expect(handler.middleware).toBe(true)
      expect(handler.route || undefined).toBeUndefined()
    }
  } finally {
    await nuxt.close()
  }
})

it('[nuxt-security] uses KV for the Nitro v3 rate limiter and prerendered headers', async() => {
  const nuxt = await loadNuxt({
    cwd: fileURLToPath(new URL('./fixtures/storageOptions', import.meta.url)),
    ready: false
  })
  try {
    // The fixture uses Nitro v2. Select the v3 adapter before Nuxt initializes the module.
    Object.assign(nuxt.options, { _nitroMajor: 3 })
    Object.assign(nuxt.options.nitro, {
      kv: { app: { driver: 'memory' } },
      $development: { kv: { dev: { driver: 'memory' } } }
    })
    await nuxt.ready()
    const { options } = nuxt.runWithContext(() => useNitro())
    const headers = { driver: 'fs', base: join(nuxt.options.buildDir, 'nuxt-security') }
    expect(options.kv).toMatchObject({
      app: { driver: 'memory' },
      '#rate-limiter-storage': { driver: 'fsLite', base: './test/fixtures/storageOptions/.nuxt/test/.data/db' }
    })
    expect(options.$development.kv).toMatchObject({ dev: { driver: 'memory' }, 'build:nuxt-security': headers })
    expect(options.$prerender.kv['build:nuxt-security']).toEqual(headers)
    expect(options.kv).not.toHaveProperty('build:nuxt-security')
    expect(options.storage).not.toHaveProperty('#rate-limiter-storage')
    expect(options.devStorage).not.toHaveProperty('build:nuxt-security')
  } finally {
    await nuxt.close()
  }
})

it('[nuxt-security] resolves the Nitro v3 LRU driver dependency from the module', async() => {
  const nuxt = await loadNuxt({ cwd: fileURLToPath(new URL('./fixtures/basicAuth', import.meta.url)), ready: false })
  try {
    Object.assign(nuxt.options, { _nitroMajor: 3 })
    await nuxt.ready()
    const { options } = nuxt.runWithContext(() => useNitro())
    const { driver } = options.kv['#rate-limiter-storage']
    expect(options.virtual[driver]()).toContain(JSON.stringify(fileURLToPath(import.meta.resolve('lru-cache'))))
  } finally {
    await nuxt.close()
  }
})
