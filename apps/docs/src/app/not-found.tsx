import Link from 'next/link';

export default function NotFound() {
  return (
    <main id="content" className="hero relative z-10 mx-auto max-w-[1328px] px-5 pt-40 sm:px-6">
      <h1 className="display max-w-[560px] text-[2.35rem] leading-[1.06] sm:text-[3.1rem]">
        <span className="silver-text">This page does not get through</span>
      </h1>
      <p className="mt-5 max-w-[460px] text-[1.08rem] leading-relaxed">
        There is nothing at this address. The page may have a new name: search for it with Ctrl K, or start over.
      </p>
      <Link href="/" className="button cut mt-8">
        All pages
      </Link>
    </main>
  );
}
