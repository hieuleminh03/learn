#!/usr/bin/env node
/**
 * Builds the self-hosted offline Excalidraw frame bundle into `public/excalidraw/`
 * using isolated React 19 + @excalidraw/excalidraw installed in `cloud/out/excalidraw-build`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(ROOT, 'cloud', 'out', 'excalidraw-build');
const OUT_DIR = path.join(ROOT, 'public', 'excalidraw');

function copyDir(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

async function main() {
  const esbuildPkgUrl = pathToFileURL(path.join(BUILD_DIR, 'node_modules', 'esbuild', 'lib', 'main.js')).href;
  const esbuild = await import(esbuildPkgUrl);

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // Copy Excalidraw's self-hosted fonts so 0 external network requests are needed offline
  const excalidrawDist = path.join(BUILD_DIR, 'node_modules', '@excalidraw', 'excalidraw', 'dist', 'prod');
  const fontsDir = path.join(excalidrawDist, 'fonts');
  if (fs.existsSync(fontsDir)) {
    copyDir(fontsDir, path.join(OUT_DIR, 'fonts'));
  }

  // Copy Excalidraw CSS directly if shipped separately in dist/prod/index.css
  const prodCss = path.join(excalidrawDist, 'index.css');

  const entryPath = path.join(BUILD_DIR, 'entry.jsx');
  const entryCode = `
window.EXCALIDRAW_ASSET_PATH = '/excalidraw/';
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw, MainMenu, WelcomeScreen } from '@excalidraw/excalidraw';
${fs.existsSync(prodCss) ? "import '@excalidraw/excalidraw/index.css';" : ''}

function summarizeElements(elements) {
  if (!Array.isArray(elements)) return '';
  const active = elements.filter((e) => e && !e.isDeleted);
  if (!active.length) return '';
  const byId = new Map(active.map((e) => [e.id, e]));
  const labels = new Map();
  for (const e of active) {
    if (e.type === 'text' && e.containerId && e.text) {
      labels.set(e.containerId, e.text.trim());
    }
  }
  const nodes = [];
  const edges = [];
  const freeTexts = [];
  for (const e of active) {
    if (['rectangle', 'diamond', 'ellipse'].includes(e.type)) {
      const lbl = labels.get(e.id) || e.type;
      nodes.push(\`[\${e.type}: \${lbl}]\`);
    } else if (e.type === 'arrow' || e.type === 'line') {
      const from = e.startBinding?.elementId ? (labels.get(e.startBinding.elementId) || byId.get(e.startBinding.elementId)?.type || '?') : null;
      const to = e.endBinding?.elementId ? (labels.get(e.endBinding.elementId) || byId.get(e.endBinding.elementId)?.type || '?') : null;
      const mid = labels.get(e.id) ? \` (\${labels.get(e.id)})\` : '';
      if (from || to) edges.push(\`\${from || 'start'} -> \${to || 'end'}\${mid}\`);
    } else if (e.type === 'text' && !e.containerId && e.text?.trim()) {
      freeTexts.push(e.text.trim());
    }
  }
  const parts = [];
  if (nodes.length) parts.push('Components: ' + nodes.join(', '));
  if (edges.length) parts.push('Connections: ' + edges.join('; '));
  if (freeTexts.length) parts.push('Annotations: ' + freeTexts.join(' | '));
  return parts.join('\\n');
}

function FrameApp() {
  const [api, setApi] = useState(null);
  const [theme, setTheme] = useState(() => {
    const q = new URLSearchParams(location.search).get('theme');
    return q === 'dark' ? 'dark' : 'light';
  });
  const apiRef = useRef(null);
  apiRef.current = api;
  const suppressChangeRef = useRef(false);
  const lastSigRef = useRef('');
  const timerRef = useRef(null);

  useEffect(() => {
    window.parent.postMessage({ type: 'lib-excalidraw:ready' }, window.location.origin);

    const onMsg = (ev) => {
      if (ev.origin !== window.location.origin) return;
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'lib-excalidraw:set-theme') {
        const nextT = msg.theme === 'dark' ? 'dark' : 'light';
        setTheme(nextT);
        if (apiRef.current) {
          apiRef.current.updateScene({
            appState: {
              theme: nextT,
              viewBackgroundColor: nextT === 'dark' ? '#131417' : '#ffffff',
            },
          });
        }
        return;
      }

      if (msg.type === 'lib-excalidraw:load' && apiRef.current) {
        suppressChangeRef.current = true;
        const nextT = msg.theme === 'dark' ? 'dark' : theme;
        setTheme(nextT);
        const elements = Array.isArray(msg.elements) ? msg.elements : [];
        if (msg.files && typeof msg.files === 'object') {
          const fileArr = Object.values(msg.files);
          if (fileArr.length) apiRef.current.addFiles(fileArr);
        }
        apiRef.current.updateScene({
          elements,
          appState: {
            theme: nextT,
            viewBackgroundColor: nextT === 'dark' ? '#131417' : '#ffffff',
            ...(msg.appState || {}),
          },
        });
        lastSigRef.current = elements.filter((e) => !e.isDeleted).map((e) => \`\${e.id}:\${e.version}\`).join('|');
        setTimeout(() => {
          suppressChangeRef.current = false;
        }, 120);
        return;
      }

      if (msg.type === 'lib-excalidraw:request-snapshot' && apiRef.current) {
        const els = apiRef.current.getSceneElements();
        const files = apiRef.current.getFiles();
        window.parent.postMessage(
          {
            type: 'lib-excalidraw:snapshot',
            elements: els,
            files,
            summary: summarizeElements(els),
          },
          window.location.origin,
        );
      }
    };

    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [theme]);

  useEffect(() => {
    if (api) {
      window.parent.postMessage({ type: 'lib-excalidraw:api-ready' }, window.location.origin);
    }
  }, [api]);

  const handleChange = (elements, appState, files) => {
    if (suppressChangeRef.current) return;
    const sig = elements.filter((e) => !e.isDeleted).map((e) => \`\${e.id}:\${e.version}\`).join('|');
    if (sig === lastSigRef.current) return;
    lastSigRef.current = sig;

    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      // Keep stored files compact (skip huge >512KB embedded raster files in D1 row)
      const compactFiles = {};
      if (files && typeof files === 'object') {
        for (const [k, f] of Object.entries(files)) {
          if (f && typeof f.dataURL === 'string' && f.dataURL.length <= 520000) {
            compactFiles[k] = f;
          }
        }
      }
      window.parent.postMessage(
        {
          type: 'lib-excalidraw:change',
          elements: elements.filter((e) => !e.isDeleted),
          files: compactFiles,
          summary: summarizeElements(elements),
        },
        window.location.origin,
      );
    }, 450);
  };

  return (
    <div style={{ width: '100vw', height: '100vh' }}>
      <Excalidraw
        excalidrawAPI={(instance) => setApi(instance)}
        theme={theme}
        initialData={{
          appState: {
            viewBackgroundColor: theme === 'dark' ? '#131417' : '#ffffff',
            currentItemFontFamily: 1,
          },
        }}
        onChange={handleChange}
        UIOptions={{
          canvasActions: {
            toggleTheme: false,
            changeViewBackgroundColor: false,
            saveToActiveFile: false,
            loadScene: true,
            export: { saveFileToDisk: true },
          },
        }}
      >
        <MainMenu>
          <MainMenu.DefaultItems.LoadScene />
          <MainMenu.DefaultItems.Export />
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.ClearCanvas />
        </MainMenu>
        <WelcomeScreen>
          <WelcomeScreen.Center>
            <WelcomeScreen.Center.Heading>System Design Canvas</WelcomeScreen.Center.Heading>
          </WelcomeScreen.Center>
        </WelcomeScreen>
      </Excalidraw>
    </div>
  );
}

createRoot(document.getElementById('root')).render(<FrameApp />);
`;
  fs.writeFileSync(entryPath, entryCode, 'utf8');

  await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    splitting: true,
    minify: true,
    format: 'esm',
    target: ['es2022'],
    jsx: 'automatic',
    jsxImportSource: 'react',
    tsconfigRaw: '{"compilerOptions":{"jsx":"react-jsx","jsxImportSource":"react"}}',
    conditions: ['production', 'browser', 'module', 'import', 'default'],
    outdir: OUT_DIR,
    entryNames: 'app',
    chunkNames: 'chunks/[name]-[hash]',
    banner: {
      js: 'globalThis.process = globalThis.process || { env: { NODE_ENV: "production" } };',
    },
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env.IS_PREACT': '"false"',
    },
    loader: {
      '.woff2': 'file',
      '.woff': 'file',
      '.ttf': 'file',
      '.svg': 'dataurl',
      '.png': 'dataurl',
    },
  });

  const extraCss = '\nhtml,body,#root{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;}\n.excalidraw .App-menu_top__left{gap:6px;}\n';
  fs.appendFileSync(path.join(OUT_DIR, 'app.css'), extraCss, 'utf8');

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="stylesheet" href="/excalidraw/app.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/excalidraw/app.js"></script>
  </body>
</html>
`;
  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), html, 'utf8');

  const jsSize = (fs.statSync(path.join(OUT_DIR, 'app.js')).size / 1024).toFixed(0);
  const cssSize = fs.existsSync(path.join(OUT_DIR, 'app.css'))
    ? (fs.statSync(path.join(OUT_DIR, 'app.css')).size / 1024).toFixed(0)
    : '0';
  console.log(`Built self-hosted Excalidraw into ${OUT_DIR} (app.js: ${jsSize} KB, app.css: ${cssSize} KB)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
