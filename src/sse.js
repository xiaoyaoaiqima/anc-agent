// Server-Sent Events for streaming agent progress to the composer.
// Frames: `event: <type>\ndata: <json>\n\n`, plus comment pings for proxies.
export function openSse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
}

export function sseSend(res, type, data) {
  if (res.writableEnded) return;
  res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

// Keeps proxies from closing the connection during long quiet stretches (model loading).
export function sseHeartbeat(res) {
  const timer = setInterval(() => {
    if (res.writableEnded) clearInterval(timer);
    else res.write(': ping\n\n');
  }, 15_000);
  return () => clearInterval(timer);
}
