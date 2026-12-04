// Runs the Edge Function (supabase/functions/assistant/index.ts) under Node 22
// so it can be tested without Supabase. Node runs the .ts file as it is because
// the file only uses type syntax that can be stripped.
//
//   PORT=5354 SUPABASE_URL=http://localhost:5315 ANTHROPIC_BASE_URL=http://localhost:5314 \
//   ANTHROPIC_API_KEY=test-key node tests/relay/serve-node.mjs
//
// It stands in for the two things the function expects from its host:
//   Deno.env.get / Deno.serve, and EdgeRuntime.waitUntil.
// SHIM_DISCONNECT chooses how a client hanging up is reported to the function,
// so both ways a real host may do it are tested: "signal" (the request's abort
// signal fires), "cancel" (the answer's stream is cancelled) or "both".
// GET /__shim reports what the function handed to EdgeRuntime.waitUntil.
// RELAY_SOURCE (optional) is the path of another copy of the function to run.
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const port = Number(process.env.PORT ?? 5354);
const mode = process.env.SHIM_DISCONNECT ?? 'both';
const background = { started: 0, settled: 0 };

globalThis.EdgeRuntime = {
  waitUntil(promise) {
    background.started += 1;
    Promise.resolve(promise).finally(() => (background.settled += 1));
  },
};

/** The request body as a web stream. Cancelling it throws the rest away instead of hanging up, as a real host does. */
function bodyOf(req) {
  const discard = () => {
    req.removeAllListeners('data');
    req.resume();
  };
  const stream = new ReadableStream({
    start(controller) {
      req.on('data', (chunk) => {
        controller.enqueue(new Uint8Array(chunk));
        if ((controller.desiredSize ?? 0) <= 0) req.pause();
      });
      req.on('end', () => {
        try {
          controller.close();
        } catch {
          // already cancelled
        }
      });
      req.on('error', (err) => {
        try {
          controller.error(err);
        } catch {
          // already cancelled
        }
      });
      req.pause();
    },
    pull() {
      req.resume();
    },
    cancel: discard,
  });
  return { stream, discard };
}

globalThis.Deno = {
  env: { get: (name) => process.env[name] },
  serve(first, second) {
    const handler = typeof first === 'function' ? first : second;
    const server = http.createServer(async (req, res) => {
      if (req.url === '/__shim') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(background));
      }
      const gone = new AbortController();
      let reader = null;
      res.on('close', () => {
        if (res.writableFinished) return;
        if (mode !== 'cancel') gone.abort();
        if (mode !== 'signal') reader?.cancel().catch(() => {});
      });
      const hasBody = !['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? 'GET');
      const body = hasBody ? bodyOf(req) : null;
      try {
        const headers = new Headers();
        for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
        const request = new Request(`http://${req.headers.host}${req.url}`, {
          method: req.method,
          headers,
          body: body?.stream,
          duplex: 'half',
          signal: gone.signal,
        });
        const response = await handler(request);
        res.writeHead(response.status, [...response.headers].flat());
        res.flushHeaders();
        if (response.body) {
          reader = response.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!res.write(value)) await new Promise((resolve) => res.once('drain', resolve));
          }
        }
        res.end();
        // Anything of the request the function chose not to read is thrown away.
        if (body && !req.readableEnded) body.discard();
      } catch {
        // The client went away mid-answer, or the function's stream ended in an error: hang up.
        res.destroy();
      }
    });
    server.listen(port, () => console.log(`relay listening on ${port}`));
    return { finished: new Promise(() => {}) };
  },
};

// RELAY_SOURCE runs another copy of the function instead (a test stands in for an out-of-date copy this way).
const source = process.env.RELAY_SOURCE
  ? pathToFileURL(process.env.RELAY_SOURCE).href
  : new URL('../../supabase/functions/assistant/index.ts', import.meta.url).href;
await import(source);
