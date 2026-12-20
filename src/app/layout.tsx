import type { Metadata, Viewport } from "next";
import "./globals.css";
import { UpdateNotice } from "@/components/reader/UpdateNotice";

export const metadata: Metadata = {
  title: { default: "Eclipse", template: "%s · Eclipse" },
  appleWebApp: { capable: true, title: "Eclipse", statusBarStyle: "default" },
  description: "Eclipse — 논문을 내 컴퓨터에 모아두고 AI로 설명·번역·요약하며 읽는 로컬 PDF 리더",
};

// iPad: without the limit, Safari zooms in on the whole page when a text field is tapped (pinching still works).
export const viewport: Viewport = { width: "device-width", initialScale: 1, maximumScale: 1 };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko" className="h-full antialiased">
      <body className="flex min-h-full flex-col">
        {children}
        <UpdateNotice />
      </body>
    </html>
  );
}
