import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Roost · 个人助理空间",
  description: "让日程、文件与调研助手在同一个群里协作，随时查看任务与交付。",
  applicationName: "Roost",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
