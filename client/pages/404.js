import Head from 'next/head';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import Wordmark from '../components/Wordmark';
import { displayFont } from '../lib/displayFont';

export default function Custom404() {
  return (
    <>
      <Head>
        <title>Page not found · WatchTogether</title>
      </Head>
      <div className={`${displayFont.variable} theme-warm min-app-h flex flex-col bg-page text-fg`}>
        <header className="mx-auto flex h-14 w-full max-w-[1200px] flex-shrink-0 items-center px-5 sm:h-16 sm:px-8">
          <Wordmark />
        </header>
        <main className="flex flex-1 items-center justify-center px-5 py-10 sm:pb-16">
          <div className="max-w-md animate-rise text-center">
            <p className="text-sm tabular-nums text-fg-3">404</p>
            <h1 className="mt-3 font-display text-[36px] font-medium leading-[1.08] tracking-[-0.02em] sm:text-[40px]">Page not found</h1>
            <p className="mt-4 text-base leading-6 text-fg-2">
              This page doesn&apos;t exist. To join a room, enter its code on the home page.
            </p>
            <Link href="/" className="btn btn-md btn-secondary mt-6 sm:mt-8">
              <ArrowLeft size={16} strokeWidth={1.5} />
              Home
            </Link>
          </div>
        </main>
      </div>
    </>
  );
}
