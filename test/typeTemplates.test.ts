import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi } from 'vitest'

const templates: { filename: string, getContents: () => string }[] = []

vi.mock('@nuxt/kit', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    hasNuxtModule: vi.fn(() => false),
    addServerHandler: vi.fn(),
    addVitePlugin: vi.fn(),
    addServerPlugin: vi.fn(),
    createResolver: () => ({ resolve: (p) => p }),
    addImportsDir: vi.fn(),
    addServerImports: vi.fn(),
    addTypeTemplate: vi.fn((template) => templates.push(template)),
    useNitro: vi.fn(() => ({ options: { routeRules: {}, virtual: {}, publicAssets: [] }, hooks: { hook: vi.fn() } })),
    installModule: vi.fn(),
    resolveServerVariant: vi.fn(() => 'nitro3'),
  }
})

import securityModule from '../src/module'

describe('[nuxt-security] type templates', () => {
  it('import the module types by path, so apps that get nuxt-security through a layer resolve them', async () => {
    const nuxt = {
      options: {
        routeRules: undefined,
        alias: {},
        security: {},
        runtimeConfig: { security: {}, private: {} },
        build: { transpile: [] },
        devServer: { url: 'http://localhost' },
        nitro: { routeRules: {}, virtual: {}, publicAssets: [] },
        vite: {},
        dev: false,
      },
      hooks: { callHook: vi.fn(), hook: vi.fn() },
      hook: vi.fn(),
    }
    await securityModule({}, nuxt)

    const modulePath = JSON.stringify(fileURLToPath(new URL('../src/module.ts', import.meta.url)))
    const contents = templates.filter(({ filename }) => filename.startsWith('types/nuxt-security')).map(({ getContents }) => getContents())
    expect(contents).toHaveLength(2)
    for (const content of contents) {
      expect(content).not.toContain("from 'nuxt-security'")
      expect(content).toContain(`from ${modulePath}`)
    }
  })
})
