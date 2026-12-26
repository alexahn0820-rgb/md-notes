/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * 수식(KaTeX)·다이어그램(Mermaid)·Anthropic SDK는 크기가 커서 설치할 때 미리 받지 않는다.
 * 빌드 결과의 import 관계를 따라가, 앱 시작점에서 이 둘을 거치지 않고 닿는 파일만 미리 받는다.
 * 나머지는 처음 쓸 때 받아 'lazy-assets' 캐시에 저장한다 (그 뒤로는 오프라인에서도 열린다).
 */
const lazyOnly = new Set<string>();
// Anthropic SDK는 "AI에게 묻기"(인터넷 필요)에서만 쓴다
const HEAVY = /node_modules[\\/](mermaid|katex|@anthropic-ai[\\/]sdk)[\\/]/;
function splitHeavy(): Plugin {
  return {
    name: 'md-notes-split-heavy',
    apply: 'build',
    generateBundle(_opts, bundle) {
      const chunks = new Map<string, { imports: string[]; dynamicImports: string[]; facadeModuleId: string | null; isEntry: boolean }>();
      for (const item of Object.values(bundle)) if (item.type === 'chunk') chunks.set(item.fileName, item);
      const keep = new Set<string>();
      const visit = (file: string) => {
        const c = chunks.get(file);
        if (!c || keep.has(file) || HEAVY.test(c.facadeModuleId ?? '')) return;
        keep.add(file);
        [...c.imports, ...c.dynamicImports].forEach(visit);
      };
      for (const [file, c] of chunks) if (c.isEntry) visit(file);
      lazyOnly.clear();
      for (const file of chunks.keys()) if (!keep.has(file)) lazyOnly.add(file);
    },
  };
}

export default defineConfig({
  // 상대 경로로 빌드해서 GitHub Pages 하위 경로나 어떤 정적 호스팅에도 올릴 수 있게 한다.
  base: './',
  plugins: [
    react(),
    splitHeavy(),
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
        manifestTransforms: [
          async (entries) => ({ manifest: entries.filter((e) => !lazyOnly.has(e.url.replace(/^\.?\//, ''))), warnings: [] }),
        ],
        runtimeCaching: [
          {
            // 파일 이름에 내용 해시가 들어 있어 한 번 받은 파일은 바뀌지 않는다
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /\/assets\/[^/]+\.(js|css|woff2?|ttf)$/.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'lazy-assets', expiration: { maxEntries: 400, maxAgeSeconds: 60 * 60 * 24 * 180 } },
          },
        ],
      },
    }),
  ],
  test: { environment: 'node' },
});
