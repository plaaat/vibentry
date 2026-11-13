import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

function codeServerProxyPlugin(): Plugin {
  return {
    name: 'code-server-proxy-support',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url) {
          // Strip code-server proxy prefixes so Vite routes normally
          if (req.url.startsWith('/absproxy/5173')) {
            req.url = req.url.slice('/absproxy/5173'.length) || '/';
          } else if (req.url.startsWith('/proxy/5173')) {
            req.url = req.url.slice('/proxy/5173'.length) || '/';
          }
        }
        next();
      });
    },
    transformIndexHtml(html, ctx) {
      // If accessed via code-server /proxy/5173/ or /absproxy/5173/, prepend proxy path
      const reqUrl = ctx.originalUrl || '';
      if (reqUrl.includes('/proxy/5173') || reqUrl.includes('/absproxy/5173')) {
        const prefix = reqUrl.includes('/absproxy/5173') ? '/absproxy/5173' : '/proxy/5173';
        return html
          .replace(/href="\/entryjs\//g, `href="${prefix}/entryjs/`)
          .replace(/src="\/entryjs\//g, `src="${prefix}/entryjs/`)
          .replace(/src="\/src\//g, `src="${prefix}/src/`)
          .replace('src="/@vite/client"', `src="${prefix}/@vite/client"`)
          .replace('from "/@react-refresh"', `from "${prefix}/@react-refresh"`);
      }
      return html;
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [codeServerProxyPlugin(), react(), tailwindcss()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    cors: true,
    allowedHosts: true,
  },
})
