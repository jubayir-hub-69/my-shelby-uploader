import type { Metadata, Viewport } from "next";
import { Geist, JetBrains_Mono } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

const geist = Geist({
  subsets: ["latin"],
  variable: "--font-geist-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

function resolveMetadataBase(): URL {
  const raw = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (raw) {
    try {
      return new URL(raw);
    } catch {
      // Fall through to default canonical origin
    }
  }
  return new URL("https://my-shelby-uploader.vercel.app");
}

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  title: {
    default: "Shelby Studio — S3-Compatible AI Object Workspace",
    template: "%s | Shelby Studio",
  },
  description:
    "Open-source, self-hostable Next.js 16 workspace, multipart uploader, object explorer, cryptographic MD5/ETag verifier, and presigned share hub for Shelby Private Beta S3-compatible AI object storage.",
  applicationName: "Shelby Studio",
  keywords: [
    "Shelby",
    "Shelby Protocol",
    "S3-compatible",
    "object storage",
    "AI datasets",
    "model checkpoints",
    "multipart upload",
    "presigned URLs",
    "DuckDB",
    "MCP",
    "Next.js",
  ],
  openGraph: {
    type: "website",
    locale: "en_US",
    siteName: "Shelby Studio",
    title: "Shelby Studio — S3-Compatible AI Object Workspace",
    description:
      "Upload, browse, stream, cryptographically verify, and share AI datasets & media on Shelby Private Beta S3-compatible storage.",
  },
  twitter: {
    card: "summary_large_image",
    title: "Shelby Studio — S3-Compatible AI Object Workspace",
    description:
      "Open-source Next.js 16 workspace, multipart uploader, object explorer, and presigned share hub for Shelby Private Beta.",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "dark light",
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#151112" },
    { media: "(prefers-color-scheme: light)", color: "#FCFAF8" },
  ],
};

// Minimal synchronous FOUC-prevention bootstrapper.
// Reads localStorage("color-scheme") ("dark" | "light") and mirrors it to both
// <meta name="color-scheme"> and <html data-theme> before first paint.
const THEME_BOOTSTRAP_SCRIPT = `(function(){try{var s=localStorage.getItem("color-scheme");if(s==="dark"||s==="light"){var m=document.querySelector('meta[name="color-scheme"]');if(m){m.setAttribute("content",s);}else{m=document.createElement("meta");m.name="color-scheme";m.content=s;document.head.appendChild(m);}document.documentElement.dataset.theme=s;}else{document.documentElement.removeAttribute("data-theme");}}catch(e){}})();`;

export default function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${geist.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-canvas text-primary font-sans antialiased selection:bg-accent-tint selection:text-primary">
        <a href="#main-content" className="shelby-skip-link">
          Skip to main content
        </a>
        <div aria-hidden="true" className="shelby-canvas-bg" />
        <div className="relative z-10 min-h-dvh">{children}</div>
      </body>
    </html>
  );
}
