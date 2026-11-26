import type { APIRoute } from 'astro';
import { subscribeSyncEvents } from '../../../lib/sync';

/** Server-Sent Events stream notifying all connected clients on any user-state mutation. */
export const GET: APIRoute = ({ request }) => {
  const enc = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(chunk));
        } catch {
          close();
        }
      };

      const unsub = subscribeSyncEvents((ev) => {
        send(`id: ${ev.seq}\nevent: change\ndata: ${JSON.stringify(ev)}\n\n`);
      });

      const timer = setInterval(() => {
        send(`: keepalive ${Date.now()}\n\n`);
      }, 25_000);

      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        unsub();
        request.signal.removeEventListener('abort', close);
        try {
          controller.close();
        } catch {}
      };
      cleanup = close;
      request.signal.addEventListener('abort', close, { once: true });

      send(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ serverTime: new Date().toISOString() })}\n\n`);
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
};
