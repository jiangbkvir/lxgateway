export default defineNuxtConfig({
  srcDir: 'admin/',
  dir: {
    public: 'admin/public',
  },
  ssr: false,
  compatibilityDate: '2026-12-08',
  css: ['~/assets/css/main.css'],
  modules: ['@element-plus/nuxt'],
  app: {
    baseURL: '/admin/',
    buildAssetsDir: 'assets',
  },
  elementPlus: {
    themes: ['dark'],
  },
})
