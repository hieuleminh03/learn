import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const outDir = path.resolve(__dirname, 'dist/client');
const preactDir = fs.existsSync(path.join(__dirname, 'node_modules', 'preact'))
  ? path.join(__dirname, 'node_modules', 'preact')
  : path.join(rootDir, 'node_modules', 'preact');

function copyDir(src: string, dst: string) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function copyPdfJsAssets(): Plugin {
  return {
    name: 'copy-pdfjs-assets',
    closeBundle() {
      const pdfRoot = path.join(rootDir, 'node_modules', 'pdfjs-dist');
      const pkgPath = path.join(pdfRoot, 'package.json');
      if (!fs.existsSync(pkgPath)) return;
      const { version } = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version: string };
      const target = path.join(outDir, 'pdfjs', version);
      for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        copyDir(path.join(pdfRoot, dir), path.join(target, dir));
      }
    },
  };
}

export default defineConfig({
  root: __dirname,
  base: '/',
  publicDir: path.join(rootDir, 'public'),
  resolve: {
    dedupe: ['preact', 'preact/hooks', 'preact/compat', 'preact/jsx-runtime', 'preact/jsx-dev-runtime'],
    alias: [
      { find: /^react\/jsx-dev-runtime$/, replacement: path.join(preactDir, 'jsx-runtime/dist/jsxRuntime.mjs') },
      { find: /^react\/jsx-runtime$/, replacement: path.join(preactDir, 'jsx-runtime/dist/jsxRuntime.mjs') },
      { find: /^react-dom$/, replacement: path.join(preactDir, 'compat/dist/compat.mjs') },
      { find: /^react$/, replacement: path.join(preactDir, 'compat/dist/compat.mjs') },
      { find: /^preact\/jsx-dev-runtime$/, replacement: path.join(preactDir, 'jsx-runtime/dist/jsxRuntime.mjs') },
      { find: /^preact\/jsx-runtime$/, replacement: path.join(preactDir, 'jsx-runtime/dist/jsxRuntime.mjs') },
      { find: /^preact\/compat$/, replacement: path.join(preactDir, 'compat/dist/compat.mjs') },
      { find: /^preact\/hooks$/, replacement: path.join(preactDir, 'hooks/dist/hooks.mjs') },
      { find: /^preact$/, replacement: path.join(preactDir, 'dist/preact.mjs') },
    ],
  },
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  plugins: [copyPdfJsAssets()],
  build: {
    outDir,
    emptyOutDir: true,
    cssCodeSplit: false,
    target: 'es2022',
    rollupOptions: {
      input: {
        app: path.resolve(__dirname, 'client/app.tsx'),
        pair: path.resolve(__dirname, 'client/pair.ts'),
      },
      output: {
        entryFileNames: 'assets/[name].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: (info) => {
          if (info.names?.some((n) => n.endsWith('.css'))) return 'assets/app.css';
          return 'assets/[name]-[hash][extname]';
        },
      },
    },
  },
});
