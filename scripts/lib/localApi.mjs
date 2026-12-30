/** Answers the app's own requests without a server: /data/ from the files, /api/ with the real handlers. */
import fs from 'node:fs/promises';
import path from 'node:path';

const HANDLERS = ['transcript', 'ocr-subs', 'curate-phrases'];

export async function answerLocally(root, url, { method = 'GET', body } = {}) {
  const { pathname } = new URL(url, 'http://localhost');
  if (pathname.startsWith('/data/')) return new Response(await fs.readFile(path.join(root, 'public', pathname)));
  const name = pathname.slice('/api/'.length);
  if (!HANDLERS.includes(name)) return new Response('{}', { status: 404 });

  const { default: handler } = await import(`../../api/${name}.js`);
  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      setHeader: () => res,
      status: (code) => {
        status = code;
        return res;
      },
      json: (data) => resolve(new Response(JSON.stringify(data), { status })),
    };
    handler({ method, url, body, headers: {} }, res).catch(reject);
  });
}
