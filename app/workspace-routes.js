const panels = ['skills', 'knowledge', 'handoff'];

export function parseWorkspaceRoute(path, { legacy = false } = {}) {
  if (!path) return { tab: 'chat' };
  const chat = /^chat\/(brand|novel)\/([a-z0-9-]+)$/.exec(path);
  if (chat) return { project: chat[1], sessionId: chat[2] };
  if (panels.includes(path)) return { tab: path };
  if (legacy && path === 'novel') return { project: 'novel', sessionId: 'main' };
  if (legacy && ['models', 'settings'].includes(path)) return { tab: 'chat', settings: true };
  return null;
}

export function workspacePath(tab, project, sessionId) {
  return panels.includes(tab) ? '/' + tab : '/chat/' + project + '/' + sessionId;
}
