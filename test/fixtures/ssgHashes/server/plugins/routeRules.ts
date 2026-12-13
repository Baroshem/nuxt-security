import { defineNitroPlugin } from 'nitropack/runtime'

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('nuxt-security:routeRules', (rules) => {
    rules['/'] = { headers: { xFrameOptions: 'DENY' } }
  })
})
