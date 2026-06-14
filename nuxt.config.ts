// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  modules: ['@nuxtjs/tailwindcss', 'shadcn-nuxt'],
  css: ['~/assets/css/tailwind.css'],
  shadcn: {
    prefix: '',
    componentDir: './app/components/ui'
  },
  nitro: {
    experimental: {
      websocket: true
    },

    externals: {
      // Mark all server-side packages with native bindings as external.
      // This prevents Nitro from bundling them, which would break the
      // relative paths to their compiled .node binaries.
      external: [
        'nodejs-whisper',
        'onnxruntime-node',
        'sharp',
        'fluent-ffmpeg',
        'formidable',
        'wavefile',
      ]
    }
  }
})
