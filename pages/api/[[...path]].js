// The standalone Next.js preview has no account backend. Never open a
// workspace or load model clients here. ECS routes /api through server.js.
export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET' && req.url.split('?')[0] === '/api/auth/status') {
    return res.status(200).json({ enabled: false, readOnlyDemo: true });
  }
  if (req.method === 'GET' && req.url.split('?')[0] === '/api/health') {
    return res.status(200).json({ ok: true, service: 'preview' });
  }
  return res.status(401).json({ error: '演示环境仅供浏览内置样书。' });
}
