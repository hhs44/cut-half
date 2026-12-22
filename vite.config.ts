import { defineConfig } from 'vitest/config';

/**
 * 两套构建：
 *   - 默认（浏览器手感原型）：常规 vite build，产出 dist/
 *   - `--mode tt`（抖音小游戏包）：lib 模式打成单文件 game.js，产出 dist-tt/
 */
export default defineConfig(({ mode }) => {
  const isTt = mode === 'tt';

  if (isTt) {
    return {
      base: './',
      // 音频走 CDN，不进 tt 主包
      publicDir: false,
      build: {
        outDir: 'dist-tt',
        emptyOutDir: true,
        target: 'es2020',
        sourcemap: false,
        // 抖音小游戏要求：一个 game.js 入口，不能有动态 import
        lib: {
          entry: 'src/main.tt.ts',
          formats: ['iife'],
          name: 'cutHalf',
          fileName: () => 'game.js',
        },
        rollupOptions: {
          output: {
            inlineDynamicImports: true,
          },
        },
      },
      define: {
        'process.env.NODE_ENV': JSON.stringify('production'),
      },
    };
  }

  return {
    base: './',
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      target: 'es2020',
      sourcemap: false,
    },
  };
});
