import { connection } from 'next/server';
import './globals.css';
import { AppProvider } from './lib/app-context';
import { AppShell } from './components/app-shell';

export const metadata = {
  title: '小墨 · 长篇小说创作工作台',
  description: '小墨 — 专为长篇小说打造的结构化 AI 创作工作台',
  icons: 'data:,',
};

export const viewport = { themeColor: '#f5f5ee' };

export default async function RootLayout({ children }) {
  await connection(); // Next.js needs the current request's CSP nonce.
  return (
    <html lang="zh-CN">
      <body>
        <AppProvider>
          <AppShell>{children}</AppShell>
        </AppProvider>
      </body>
    </html>
  );
}
