import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "K TECH Marketing Assistant",
  description: "Internal marketing and business development assistant for K TECH",
  robots: "noindex, nofollow",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="bg-slate-50 font-sans antialiased">{children}</body>
    </html>
  );
}
