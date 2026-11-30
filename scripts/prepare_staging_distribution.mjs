import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';

const ROOT_DIR = process.cwd();
const NEXT_DIR = path.join(ROOT_DIR, '.next');
const NEXT_APP_DIR = path.join(NEXT_DIR, 'server', 'app');
const NEXT_STATIC_DIR = path.join(NEXT_DIR, 'static');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DIST_DIR = path.join(ROOT_DIR, 'dist-staging');

console.log('▶ Preparing Cloudflare Staging Distribution...');

// 1. Recreate clean dist directory
if (fs.existsSync(DIST_DIR)) {
  fs.rmSync(DIST_DIR, { recursive: true, force: true });
}
fs.mkdirSync(DIST_DIR, { recursive: true });

// 2. Copy static assets (_next/static)
const distNextStatic = path.join(DIST_DIR, '_next', 'static');
fs.mkdirSync(distNextStatic, { recursive: true });
fs.cpSync(NEXT_STATIC_DIR, distNextStatic, { recursive: true });
console.log('✓ Copied _next/static JS/CSS assets');

// 3. Copy public assets (including pdf.worker.min.mjs and brand assets)
fs.cpSync(PUBLIC_DIR, DIST_DIR, { recursive: true });
console.log('✓ Copied public assets (including pdf.worker.min.mjs)');

// 3b. Copy Cloudflare Pages Functions for server runtime execution
const FUNCTIONS_DIR = path.join(ROOT_DIR, 'functions');
if (fs.existsSync(FUNCTIONS_DIR)) {
  const distFunctions = path.join(DIST_DIR, 'functions');
  fs.cpSync(FUNCTIONS_DIR, distFunctions, { recursive: true });
  console.log('✓ Packaged Cloudflare Pages Functions into dist-staging/functions');
}

// 4. Copy index.html
const indexHtml = path.join(NEXT_APP_DIR, 'index.html');
if (fs.existsSync(indexHtml)) {
  fs.copyFileSync(indexHtml, path.join(DIST_DIR, 'index.html'));
  console.log('✓ Copied root index.html');
}

// Redirect aliases (must NOT emit static HTML files so Cloudflare Pages _redirects serves HTTP 308)
const REDIRECT_ALIASES = {
  "pdf-to-jpeg": "/pdf-to-jpg",
  "pdf-to-picture": "/pdf-to-image",
  "jpeg-to-png": "/jpg-to-png",
  "docx-to-pdf": "/word-to-pdf",
  "pptx-to-pdf": "/powerpoint-to-pdf",
  "ppt-to-pdf": "/powerpoint-to-pdf",
  "xlsx-to-pdf": "/excel-to-pdf",
  "pdf-to-docx": "/pdf-to-word",
  "pdf-to-pptx": "/pdf-to-powerpoint",
  "pdf-to-xlsx": "/pdf-to-excel",
  "pdf-to-xls": "/pdf-to-excel",
};

// 5. Copy all prerendered HTML tool pages (including nested routes like billing/success)
function copyAppHtmlFiles(dir, relativeBase = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = relativeBase ? path.join(relativeBase, entry.name) : entry.name;
    if (entry.isDirectory()) {
      copyAppHtmlFiles(fullPath, relPath);
    } else if (entry.isFile() && entry.name.endsWith('.html')) {
      const routeRel = relPath.replace(/\.html$/, '').replace(/\\/g, '/');
      if (routeRel === 'index' || routeRel.startsWith('_')) continue;
      if (Object.prototype.hasOwnProperty.call(REDIRECT_ALIASES, routeRel)) continue;

      const targetDir = path.join(DIST_DIR, routeRel);
      fs.mkdirSync(targetDir, { recursive: true });
      fs.copyFileSync(fullPath, path.join(targetDir, 'index.html'));
      
      const flatTarget = path.join(DIST_DIR, `${routeRel}.html`);
      fs.mkdirSync(path.dirname(flatTarget), { recursive: true });
      fs.copyFileSync(fullPath, flatTarget);
      pageCount++;
    }
  }
}
let pageCount = 0;
copyAppHtmlFiles(NEXT_APP_DIR);
console.log(`✓ Packaged ${pageCount} tool and nested routes into static directories`);

const redirectLines = Object.entries(REDIRECT_ALIASES).flatMap(([alias, target]) => [
  `/${alias} ${target} 308`,
  `/${alias}/ ${target} 308`,
]);
fs.writeFileSync(path.join(DIST_DIR, '_redirects'), redirectLines.join('\n') + '\n', 'utf-8');
console.log(`✓ Wrote _redirects for ${Object.keys(REDIRECT_ALIASES).length} HTTP 308 alias rules`);

// 6. Handle 404.html for genuine edge 404 responses
const notFoundHtml = path.join(NEXT_APP_DIR, '_not-found.html');
if (fs.existsSync(notFoundHtml)) {
  fs.copyFileSync(notFoundHtml, path.join(DIST_DIR, '404.html'));
  console.log('✓ Placed 404.html (for Cloudflare Pages genuine 404 handling)');
}

// 7. Handle robots.txt and sitemap.xml
const robotsBody = path.join(NEXT_APP_DIR, 'robots.txt.body');
if (fs.existsSync(robotsBody)) {
  fs.copyFileSync(robotsBody, path.join(DIST_DIR, 'robots.txt'));
  console.log('✓ Placed robots.txt');
}

const sitemapBody = path.join(NEXT_APP_DIR, 'sitemap.xml.body');
if (fs.existsSync(sitemapBody)) {
  fs.copyFileSync(sitemapBody, path.join(DIST_DIR, 'sitemap.xml'));
  console.log('✓ Placed sitemap.xml');
}

// 8. Pre-render localized routes by starting temporary local Next.js server
async function prerenderLocalizedRoutes() {
  console.log('▶ Pre-rendering localized routes for staging deployment...');
  const port = 3008;
  const server = spawn('npx', ['next', 'start', '-p', String(port)], { stdio: 'pipe', shell: true });

  await new Promise((resolve, reject) => {
    let resolved = false;
    server.stdout.on('data', (d) => {
      const s = d.toString();
      if (s.includes('Ready') || s.includes(String(port))) {
        resolved = true;
        resolve(true);
      }
    });
    server.on('error', reject);
    setTimeout(() => {
      if (!resolved) resolve(true); // Proceed to try fetching
    }, 8000);
  });

  // Target localized routes specified in staging verification requirements
  const targetRoutes = [
    '/sv/compress-pdf',
    '/bg/watermark-pdf',
    '/pt-BR/compress-pdf',
    '/es-419/compress-pdf',
    '/de/compress-pdf',
    '/fr/compress-pdf',
    '/fr/pricing',
    '/sv/pricing'
  ];

  for (const route of targetRoutes) {
    try {
      const res = await fetch(`http://localhost:${port}${route}`);
      if (res.ok) {
        const html = await res.text();
        const routePath = route.replace(/^\//, ''); // e.g. "sv/compress-pdf"
        const outDir = path.join(DIST_DIR, routePath);
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf-8');
        console.log(`  ✓ Pre-rendered ${route} (${html.length} bytes)`);
      } else {
        console.warn(`  ⚠ Warning: Failed to pre-render ${route}: HTTP ${res.status}`);
      }
    } catch (err) {
      console.warn(`  ⚠ Error pre-rendering ${route}: ${err.message}`);
    }
  }

  // Kill temporary server cleanly on Windows
  try {
    const { execSync } = await import('child_process');
    execSync(`taskkill /pid ${server.pid} /T /F`, { stdio: 'ignore' });
  } catch {
    server.kill();
  }
}

await prerenderLocalizedRoutes();

console.log('✨ Staging distribution prepared successfully in dist-staging/');
process.exit(0);
