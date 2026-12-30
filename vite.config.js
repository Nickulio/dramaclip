import { defineConfig, loadEnv } from 'vite';

/**
 * Local dev plugin that mounts /api/* Vercel serverless handlers directly inside Vite
 * (supporting both GET and JSON POST bodies + .env/.env.local variables)
 * so `npm run dev` and iPad LAN testing mirror Vercel deployments.
 */
function localApiPlugin(envVars) {
  return {
    name: 'dramaclip-local-api',
    configureServer(server) {
      // Expose non-VITE_ env vars like GEMINI_API_KEY from .env / .env.local to local /api handlers
      for (const [key, val] of Object.entries(envVars)) {
        if (process.env[key] === undefined) {
          process.env[key] = val;
        }
      }

      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !req.url.startsWith('/api/')) return next();

        const urlObj = new URL(req.url, 'http://localhost');
        const route = urlObj.pathname.replace(/^\/api\//, '').replace(/\/+$/, '');

        if (!['transcript', 'curate-phrases', 'ocr-subs'].includes(route)) return next();

        const wrappedRes = {
          statusCode: 200,
          setHeader(k, v) {
            res.setHeader(k, v);
          },
          status(code) {
            res.statusCode = code;
            return this;
          },
          json(payload) {
            if (!res.headersSent) {
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
            }
            res.end(JSON.stringify(payload));
          },
        };

        try {
          if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const rawBody = Buffer.concat(chunks).toString('utf8');
            try {
              req.body = rawBody ? JSON.parse(rawBody) : {};
            } catch {
              req.body = rawBody;
            }
          }

          const mod = await server.ssrLoadModule(`/api/${route}.js`);
          const handler = mod.default;
          if (typeof handler !== 'function') return next();

          req.query = Object.fromEntries(urlObj.searchParams.entries());
          await handler(req, wrappedRes);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({
              error: err?.message || 'Local API route error',
              code: 'LOCAL_API_ERROR',
            })
          );
        }
      });
    },
  };
}

/** The small AI gets its 27 MB engine from a CDN and keeps it, so the copy Vite adds to every build is not used. */
const withoutEngineCopy = {
  name: 'dramaclip-without-engine-copy',
  generateBundle(_, bundle) {
    for (const name of Object.keys(bundle)) if (/ort-wasm.*\.wasm$/.test(name)) delete bundle[name];
  },
};

export default defineConfig(({ mode }) => {
  const envVars = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [localApiPlugin(envVars)],
    worker: { format: 'es', plugins: () => [withoutEngineCopy] },
    server: {
      port: 5173,
      host: true,
    },
    build: {
      target: 'es2020',
      outDir: 'dist',
    },
  };
});
