import Link from "next/link";

/** When the prompts can't be read: the database is down or has nothing for this pack yet. */
export function ShopShut() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[42rem] flex-col justify-center px-4">
      <h1 className="display-condensed text-[clamp(2.75rem,8vw,4.5rem)]">The crate&rsquo;s being restocked.</h1>
      <p className="mt-3 text-paper-dim">Today&rsquo;s records didn&rsquo;t load. Try again in a minute.</p>
      <Link href="/" className="smallprint mt-6 inline-flex min-h-11 items-center text-paper-dim hover:text-paper">
        Back to the shop
      </Link>
    </main>
  );
}
