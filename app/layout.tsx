import type { Metadata } from "next";
import { Manrope, Be_Vietnam_Pro, JetBrains_Mono } from "next/font/google";
import "./globals.css";

// Display headings
const manrope = Manrope({
  variable: "--font-manrope",
  subsets: ["latin"],
  weight: ["600", "700", "800"],
});

// Body copy
const beVietnam = Be_Vietnam_Pro({
  variable: "--font-be-vietnam",
  subsets: ["latin"],
  weight: ["400", "500"],
});

// Labels / data
const jetbrains = JetBrains_Mono({
  variable: "--font-jetbrains",
  subsets: ["latin"],
  weight: ["500"],
});

export const metadata: Metadata = {
  title: "Elango · live",
  description: "A living AI character walking Tamil Nadu.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${manrope.variable} ${beVietnam.variable} ${jetbrains.variable} h-full antialiased`}
    >
      <head>
        {/* Material Symbols — vector icon set used across the UI */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@24,400,0,0&display=swap"
        />
      </head>
      <body className="min-h-full bg-background text-on-surface">{children}</body>
    </html>
  );
}
