'use client';

import { useEffect } from 'react';

export function WorkspaceBoot() {
  useEffect(() => {
    // Attach the existing workspace interactions after React hydrates the page.
    import('./workspace-controller.js').catch(() => {
      const notice = document.getElementById('notice');
      notice.textContent = '工作区加载失败，请刷新页面后重试。';
      notice.hidden = false;
    });
  }, []);

  return null;
}
