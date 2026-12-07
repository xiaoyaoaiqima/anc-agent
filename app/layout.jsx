import { connection } from 'next/server';
import './globals.css';

export const metadata = {
  title: 'ANC Agent · 工作区',
  description: 'ANC Agent 组织级 Agent 演示工作台',
  icons: 'data:,',
};

export const viewport = { themeColor: '#f5f5ee' };

export default async function RootLayout({ children }) {
  await connection(); // Next.js needs the current request's CSP nonce.
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
