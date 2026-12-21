/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // 상대 경로로 빌드해서 GitHub Pages 하위 경로나 어떤 정적 호스팅에도 올릴 수 있게 한다.
  base: './',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'MD 노트',
        short_name: 'MD노트',
        description: '마크다운 노트 – GitHub 동기화 PWA',
        lang: 'ko',
        start_url: './',
        scope: './',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#4f46e5',
        // 안드로이드·PC: 앱 아이콘을 길게 누르거나 오른쪽 클릭하면 "빠른 메모"
        // 안드로이드: 다른 앱의 "공유"에서 MD 노트를 고르면 빠른 메모로
        share_target: {
          action: './',
          method: 'GET',
          params: { title: 'title', text: 'text', url: 'url' },
        },
        shortcuts: [
          { name: '빠른 메모', short_name: '메모', url: './?memo=1', icons: [{ src: 'pwa-192.png', sizes: '192x192' }] },
          { name: '오늘 데일리 노트', short_name: '오늘', url: './?daily=1', icons: [{ src: 'pwa-192.png', sizes: '192x192' }] },
        ],
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        navigateFallback: 'index.html',
      },
    }),
  ],
  test: { environment: 'node' },
});
