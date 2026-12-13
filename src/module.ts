import { defineNuxtModule, addServerHandler, installModule, addVitePlugin, addServerPlugin, createResolver, addImportsDir, useNitro, addServerImports, addTypeTemplate, hasNuxtModule, resolveServerVariant } from '@nuxt/kit'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readFile, readdir } from 'node:fs/promises'
import { join, isAbsolute } from 'pathe'
import { defu } from 'defu'
import viteRemove from 'unplugin-remove/vite'
import { getHeadersApplicableToAllResources } from './utils/headers'
import { generateHash } from './utils/crypto'
import { defuReplaceArray } from './utils/merge'
import { defaultSecurityConfig } from './defaultConfig'
import type { Nuxt } from '@nuxt/schema'
import type { Nitro, NitroConfig } from 'nitropack'
import type { ModuleOptions } from './types/module'

export * from './types/module'
export * from './types/headers'
export * from './types/middlewares'

export default defineNuxtModule<ModuleOptions>({
  meta: {
    name: 'nuxt-security',
    configKey: 'security'
  },
  async setup (options, nuxt) {
    // Auto-disable security middleware for @nuxt/hints hydration route only if hints module is present
    if (hasNuxtModule('@nuxt/hints')) {
      nuxt.options.routeRules = nuxt.options.routeRules || {}
      nuxt.options.routeRules['/__nuxt_hints/**'] = {
        security: {
          rateLimiter: false,
          requestSizeLimiter: false,
          xssValidator: false,
          corsHandler: false,
        }
      }
    }
    const resolver = createResolver(import.meta.url)

    nuxt.options.build.transpile.push(resolver.resolve('./runtime'))

    // The server runtime imports Nitro and h3 from the adapter of the Nitro major in use
    const serverApi = resolveServerVariant({ nitro2: 'nitro2', nitro3: 'nitro3' } as const)
    nuxt.options.alias['#nuxt-security/server'] = resolver.resolve(`./runtime/nitro/adapters/${serverApi ?? 'nitro2'}`)

    // First merge module options with default options
    const strict = options.strict || nuxt.options.security?.strict || nuxt.options.runtimeConfig.security?.strict || false
    nuxt.options.security = defuReplaceArray(
      { ...options, ...nuxt.options.security },
      {
        ...defaultSecurityConfig(nuxt.options.devServer.url, strict)
      }
    )

    // Then transfer basicAuth to private runtimeConfig
    nuxt.options.runtimeConfig.private = defu(
      nuxt.options.runtimeConfig.private,
      {
        basicAuth: nuxt.options.security.basicAuth
      }
    )
    delete (nuxt.options.security as any).basicAuth

    // Lastly, merge runtimeConfig with module options
    nuxt.options.runtimeConfig.security = defu(
      nuxt.options.runtimeConfig.security,
      {
        ...nuxt.options.security
      }
    )

    // At this point we have all security options merged into runtimeConfig
    const securityOptions = nuxt.options.runtimeConfig.security

    // Disable module when `enabled` is set to `false`
    if (!securityOptions.enabled) { return }

    // Register transform plugin to remove loggers
    if (securityOptions.removeLoggers) {
      if (securityOptions.removeLoggers !== true) {
        // Uses the legacy unplugin-remove plugin method
        // This method is deprecated and will be removed in the future
        addVitePlugin(viteRemove(securityOptions.removeLoggers))

      } else if (!nuxt.options.dev) {
        // Uses the native method by Vite, except in dev mode
        // Vite can use either esbuild or terser
        if (nuxt.options.vite.build?.minify === 'terser') {
          // In case of terser, set the drop_console and drop_debugger options
          nuxt.options.vite.build = defu(
            {
              terserOptions: { compress: { drop_console: true, drop_debugger: true } }
            },
            nuxt.options.vite.build
          )
        } else {
          // In case of esbuild, set the drop option
          nuxt.options.vite.esbuild = defu(
            {
              drop: ['console', 'debugger'] as ('console' | 'debugger')[],
            },
            nuxt.options.vite.esbuild
          )
        }
      }
    }

    // Copy security headers that apply to all resources into standard route rules
    // First insert global security config
    if (securityOptions.headers) {
      const globalSecurityHeaders = getHeadersApplicableToAllResources(securityOptions.headers)
      nuxt.options.nitro.routeRules = defuReplaceArray(
        { '/**' : { headers: globalSecurityHeaders } },
        nuxt.options.nitro.routeRules
      )
    }
    // Then insert route specific security headers
    for (const route in nuxt.options.nitro.routeRules) {
      const rule = nuxt.options.nitro.routeRules[route]
      if (rule && rule.security) {
        // Nitro v3 rejects route rules that do not survive a JSON round-trip, Nitro v2 serializes them the same way
        rule.security = JSON.parse(JSON.stringify(rule.security))
      }
      if (rule && rule.security && rule.security.headers) {
        const { security : { headers } } = rule
        const routeSecurityHeaders = getHeadersApplicableToAllResources(headers)
        nuxt.options.nitro.routeRules[route] = defuReplaceArray(
          { headers: routeSecurityHeaders },
          rule
        )
      }
    }

    // Register nitro plugin to manage security rules at the level of each route
    addServerPlugin(resolver.resolve('./runtime/nitro/plugins/00-routeRules'))

    // Register nitro plugin to enable Subresource Integrity
    addServerPlugin(resolver.resolve('./runtime/nitro/plugins/20-subresourceIntegrity'))

    // Register nitro plugin to enable CSP Hashes for SSG
    addServerPlugin(resolver.resolve('./runtime/nitro/plugins/30-cspSsgHashes'))

    // Nitro plugin to enable CSP Nonce for SSR
    addServerPlugin(resolver.resolve('./runtime/nitro/plugins/40-cspSsrNonce'))

    // Register nitro plugin to update CSP with actual nonce or hashes
    addServerPlugin(resolver.resolve('./runtime/nitro/plugins/50-updateCsp'))

    // Recombine HTML from DOM tree
    addServerPlugin(resolver.resolve('./runtime/nitro/plugins/60-recombineHtml'))

    // Register nitro plugin to insert Security Headers in response
    addServerPlugin(resolver.resolve('./runtime/nitro/plugins/70-securityHeaders'))

    // Register nitro plugin to hide X-Powered-By header
    addServerPlugin(resolver.resolve('./runtime/nitro/plugins/80-hidePoweredBy'))

    // Register nitro plugin to save and retrieve prerendered headers in SSG mode
    addServerPlugin(resolver.resolve('./runtime/nitro/plugins/90-prerenderedHeaders'))

    // Register hook that will reorder nitro plugins to be applied last
    reorderNitroPlugins(nuxt)

    // Register request size limiter middleware
    // Nitro v3 registers a handler without a route as global middleware only when it is marked as one
    addServerHandler({
      middleware: true,
      handler: resolver.resolve('./runtime/server/middleware/requestSizeLimiter')
    })

    // Register CORS middleware
    addServerHandler({
      middleware: true,
      handler: resolver.resolve('./runtime/server/middleware/corsHandler')
    })

    // Register allowed methods restricter middleware
    addServerHandler({
      middleware: true,
      handler: resolver.resolve('./runtime/server/middleware/allowedMethodsRestricter')
    })

    // Register rate limiter middleware
    registerStorage(nuxt, securityOptions, serverApi === 'nitro3')
    addServerHandler({
      middleware: true,
      handler: resolver.resolve('./runtime/server/middleware/rateLimiter')
    })

    // Register XSS validator middleware
    addServerHandler({
      middleware: true,
      handler: resolver.resolve('./runtime/server/middleware/xssValidator')
    })

    // Register basicAuth middleware that is disabled by default
    const basicAuthConfig = nuxt.options.runtimeConfig.private.basicAuth
    if (basicAuthConfig && (basicAuthConfig.enabled || (basicAuthConfig as any)?.value?.enabled)) {
      const route: string = (basicAuthConfig as any).route || ''
      addServerHandler({
        // Nitro v2 runs a routed middleware below its route too, Nitro v3 only on the route itself
        route: route && serverApi === 'nitro3' ? join(route, '**') : route,
        middleware: true,
        handler: resolver.resolve('./runtime/server/middleware/basicAuth')
      })
    }

    // Import CSURF module
    if (securityOptions.csrf) {
      if (Object.keys(securityOptions.csrf).length) {
        await installModule('nuxt-csurf', securityOptions.csrf)
      } else {
        await installModule('nuxt-csurf')
      }
    }

    // Import composables
    addImportsDir(resolver.resolve('./runtime/composables'))
    addServerImports([{ name: 'defuReplaceArray', from: resolver.resolve('./utils/merge')}])

    // Record SRI Hashes in the Virtual File System at build time
    let sriHashes: Record<string, string> = {}
    nuxt.options.nitro.virtual = defu(
      { '#sri-hashes': () => `export default ${JSON.stringify(sriHashes)}` },
      nuxt.options.nitro.virtual
    )
    nuxt.hook('nitro:build:before', async(nitro) => {
      sriHashes = await hashBundledAssets(nitro)
    })

    // Apps that get nuxt-security through a layer cannot resolve the bare package name under strict package managers
    const moduleTypes = JSON.stringify(fileURLToPath(import.meta.url))

    addTypeTemplate({
      filename: "types/nuxt-security.d.ts",
      getContents: () => `// Generated by nuxt-security
import type { HookResult } from '@nuxt/schema'
import type { ModuleOptions, BasicAuth } from ${moduleTypes}

declare module 'nuxt/schema' {
  interface NuxtOptions {
    security: ModuleOptions
  }
  interface RuntimeConfig {
    security: ModuleOptions,
    private: { basicAuth: BasicAuth | false, [key: string]: any }
  }
  interface NuxtHooks {
    'nuxt-security:prerenderedHeaders': (prerenderedHeaders: Record<string, Record<string, string>>) => HookResult
  }
}

export {}
`
    }, { nitro: true, nuxt: true });

    addTypeTemplate({
      filename: "types/nuxt-security-nitro.d.ts",
      getContents: () => serverApi === 'nitro3' ? `// Generated by nuxt-security
import type { NuxtSecurityRuntimeHooks } from ${moduleTypes}

declare module 'nitro/types' {
  interface NitroRuntimeHooks extends NuxtSecurityRuntimeHooks {}
}
` : `// Generated by nuxt-security
import type { NuxtSecurityRouteRules, NuxtSecurityRuntimeHooks } from ${moduleTypes}

declare module 'nitropack/types' {
  interface NitroRouteConfig {
    security?: NuxtSecurityRouteRules;
  }
  interface NitroRuntimeHooks extends NuxtSecurityRuntimeHooks {}
}
declare module 'nitropack' {
  interface NitroRouteConfig {
    security?: NuxtSecurityRouteRules;
  }
  interface NitroRuntimeHooks extends NuxtSecurityRuntimeHooks {}
}
`
    }, { nitro: true, nuxt: false });

    // Register init hook to add pre-rendered headers to responses
    nuxt.hook('nitro:init', nitro => {
      nitro.hooks.hook('prerender:done', async() => {
        // Add the prenredered headers to the Nitro server assets
        nitro.options.serverAssets.push({
          baseName: 'nuxt-security',
          dir: createResolver(nuxt.options.buildDir).resolve('./nuxt-security')
        })

        // In some Nitro presets (e.g. Vercel), the header rules are generated for the static server
        // By default we update the nitro headers route rules with their calculated value to support this possibility
        const prerenderedHeadersFile = join(nuxt.options.buildDir, 'nuxt-security/headers.json')
        const prerenderedHeaders: Record<string, Record<string, string>> = existsSync(prerenderedHeadersFile)
          ? JSON.parse(await readFile(prerenderedHeadersFile, 'utf-8'))
          : {}

        if (securityOptions.ssg && securityOptions.ssg.exportToPresets) {
          const prerenderedHeadersRouteRules = Object.fromEntries(Object.entries(prerenderedHeaders).map(([route, headers]) => [route, { headers }]))
          const n = useNitro()
          n.options.routeRules = defuReplaceArray(
            prerenderedHeadersRouteRules,
            n.options.routeRules
          )
        }

        // Call the nuxt hook to allow user access to the prerendered headers
        nuxt.hooks.callHook('nuxt-security:prerenderedHeaders', prerenderedHeaders)
      })
    })
  }
})

type KVConfig = { kv?: NitroConfig['storage'] }

function registerStorage(nuxt: Nuxt, securityOptions: ModuleOptions, nitro3: boolean) {
  nuxt.hook('nitro:config', (config) => {
    const { name, options } = defu(
      securityOptions.rateLimiter ? securityOptions.rateLimiter.driver : undefined,
      { name: 'lruCache' }
    )
    let driver: string = name
    if (nitro3 && (name === 'lruCache' || name === 'lru-cache')) {
      // Nitro resolves driver dependencies from the app, which may have an older lru-cache.
      driver = '#nitro/virtual/nuxt-security-lru-cache'
      config.virtual ??= {}
      config.virtual[driver] = () => `
import lruCache from 'unstorage/drivers/lru-cache'
import * as lib from ${JSON.stringify(fileURLToPath(import.meta.resolve('lru-cache')))}
export default options => lruCache({ ...options, lib })
`
    }
    const rateLimiter = { '#rate-limiter-storage': { driver, ...options } }
    const prerenderedHeaders = {
      'build:nuxt-security': {
        driver: 'fs',
        base: join(nuxt.options.buildDir, 'nuxt-security')
      }
    }

    if (nitro3) {
      const storage = config as KVConfig & { $development?: KVConfig, $prerender?: KVConfig }
      storage.kv = defu(rateLimiter, storage.kv)
      for (const env of ['$development', '$prerender'] as const) {
        const overrides = storage[env] ??= {}
        overrides.kv = defu(overrides.kv, prerenderedHeaders)
      }
    } else {
      config.storage = defu(rateLimiter, config.storage)
      config.devStorage = defu(config.devStorage, prerenderedHeaders)
    }
  })
}

function reorderNitroPlugins(nuxt: Nuxt) {
  const prefix = createResolver(import.meta.url).resolve('./runtime/nitro/plugins')
  const securityLast = (a: string, b: string) => Number(a.startsWith(prefix)) - Number(b.startsWith(prefix))

  nuxt.hook('nitro:init', nitro => {
    nitro.options.plugins.sort(securityLast)
    // The prerenderer scans the app's plugins after prerender:config.
    nitro.hooks.hook('prerender:init', prerenderer => {
      prerenderer.options.plugins.sort(securityLast)
    })
  })
}

async function hashBundledAssets(nitro: Nitro) {
  const hashAlgorithm = 'SHA-384'
  const sriHashes: Record<string, string> = {}

  // Will be later necessary to construct url
  const { cdnURL: appCdnUrl = '', baseURL: appBaseUrl } = nitro.options.runtimeConfig.app

  // Go through all public assets folder by folder
  const publicAssets = nitro.options.publicAssets
  for (const publicAsset of publicAssets) {
    const { dir, baseURL = '' } = publicAsset

    if (existsSync(dir)) {
      // Node 16 compatibility maintained
      // Node 18.17+ supports recursive option on readdir
      // const entries = await readdir(dir, { withFileTypes: true, recursive: true })
      const entries = await readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isFile()) {

          // Node 16 compatibility maintained
          // Node 18.17+ supports entry.path on DirEnt
          // const fullPath = join(entry.path, entry.name)
          const path = join(dir, entry.name)
          const content = await readFile(path)
          const hash = await generateHash(content, hashAlgorithm)
          // construct the url as it will appear in the head template
          const fullPath = join(baseURL, entry.name)
          let url: string
          if (appCdnUrl) {
            // If the cdnURL option was set, the url will be in the form https://...
            const relativePath = isAbsolute(fullPath) ? fullPath.slice(1) : fullPath
            const abdsoluteCdnUrl = appCdnUrl.endsWith('/') ? appCdnUrl : appCdnUrl + '/'
            url = new URL(relativePath, abdsoluteCdnUrl).href
          } else {
            // If not, the url will be in a relative form: /_nuxt/...
            url = join('/', appBaseUrl, fullPath)
          }
          sriHashes[url] = hash
        }
      }
    }
  }


  return sriHashes
}
