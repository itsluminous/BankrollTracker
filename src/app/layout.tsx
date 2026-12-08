"use client";

import './globals.css';
import { Inter } from 'next/font/google';
import { Toaster } from "@/components/ui/toaster";
import { useEffect } from 'react';
import { I18nextProvider } from 'react-i18next';
import i18n from '@/lib/i18n';
import Footer from '@/components/footer';
import { registerSW } from '@/lib/pwa';
import { AppProviders } from '@/components/app-providers';
import { ThemeSync } from '@/components/theme-sync';
import { THEME_COLORS, THEME_INIT_SCRIPT } from '@/lib/theme';

const inter = Inter({ subsets: ['latin'] });

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  useEffect(() => {
    document.title = "Balance Tracker";
    registerSW();
  }, []);

  return (
    <I18nextProvider i18n={i18n}>
      {/* The head script sets the `dark` class and color-scheme on <html> before React hydrates. */}
      <html lang="en" suppressHydrationWarning>
        <head>
          <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
          <meta name="color-scheme" content="light dark" />
          {/* When the head script turned this meta dark, React may add a second light one while hydrating;
              ThemeSync then sets every theme-color meta, so both carry the current colour. */}
          <meta name="theme-color" content={THEME_COLORS.light} suppressHydrationWarning />
          {/* Before the first paint: the theme from the stored choice or the system (src/lib/theme.ts). */}
          <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
          <meta name="apple-mobile-web-app-capable" content="yes" />
          <meta name="apple-mobile-web-app-status-bar-style" content="default" />
          <meta name="apple-mobile-web-app-title" content="Balance Tracker" />
          <link rel="apple-touch-icon" href="/icon-192x192.svg" />
        </head>
        <body className={`${inter.className} antialiased flex flex-col min-h-screen`}>
          <ThemeSync />
          <AppProviders>
            <div className="flex-grow">
              {children}
            </div>
          </AppProviders>
          <Footer />
          <Toaster />
        </body>
      </html>
    </I18nextProvider>
  );
}
