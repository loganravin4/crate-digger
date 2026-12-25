import type { Metadata } from "next";
import { NotesPage } from "@/components/NotesPage";
import { CONTACT_EMAIL } from "@/lib/site";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Crate Digger stores: your game progress and stats, in your own browser, plus the guesses and prompt reports sent to improve the game.",
  alternates: { canonical: "/privacy" },
};

// Draft: have a lawyer review before launch. Confirm the provider list still matches LLM_PROVIDERS.
export default function PrivacyPage() {
  return (
    <NotesPage title="Privacy" updated="December 25, 2026">
      <p>
        Crate Digger has no accounts, no ads, no third-party analytics, and no tracking across sites. We never ask for your
        name or email, and we don&rsquo;t sell or share personal information.
      </p>
      <h2>What&rsquo;s stored in your browser</h2>
      <p>
        Your answers for today&rsquo;s sets, your stats (games played, streak, best score), your clock and sound settings,
        and two random IDs (described below) are saved in your browser&rsquo;s local storage. Your stats and settings never
        leave your device. Clear your browser&rsquo;s site data to delete all of it; that also replaces both IDs, so
        nothing sent afterward can be matched to earlier records.
      </p>
      <h2>Your guesses</h2>
      <p>
        After each round of a daily set, we receive the prompt, the date, the answer you landed (if any), and the guesses
        that weren&rsquo;t on the list, exactly as you typed them. They come with a random ID your browser makes up each
        day, so one device counts once per day; the ID changes the next day and isn&rsquo;t linked to you or to anything
        else. We use guesses to see which answers players find and which correct answers our lists are missing. Practice
        rounds aren&rsquo;t logged this way.
      </p>
      <p>
        In daily and practice rounds alike, a guess that isn&rsquo;t on our list is sent to our server to be checked. We
        save what was typed with the result and how many times it was asked, but with no ID, so the next player who types
        it gets an instant answer. Please don&rsquo;t type personal information into the answer box.
      </p>
      <h2>Reporting a prompt</h2>
      <p>
        If you tap &ldquo;Report this prompt&rdquo; on your results, we receive which prompt you reported and a second random
        ID that stays the same on your device, so one device counts once. Nothing is sent unless you tap the button.
      </p>
      <h2>How long we keep it</h2>
      <p>
        We keep guesses, reports, and checked guesses that turned out wrong for 12 months, then delete them. Checked
        guesses that turned out right become part of our answer lists and are kept. Counts that can&rsquo;t identify a
        device may be kept longer.
      </p>
      <h2>Sharing results</h2>
      <p>
        &ldquo;Share the tracklist&rdquo; copies a short text summary to your clipboard or opens your device&rsquo;s share
        sheet. Nothing is sent to us.
      </p>
      <h2>Service providers</h2>
      <p>
        The site is hosted by Vercel, and guesses, checked answers, and reports are stored with Neon. They process this data only to run
        the site for us. Like any website, the host may keep standard request logs (such as IP address and browser type)
        for security and reliability.
      </p>
      <p>
        When you type an answer that isn&rsquo;t on our list, our server checks it before scoring it. It sends what you
        typed, along with the prompt, to Deezer&rsquo;s music catalog and to Wikipedia&rsquo;s search, and it may ask an
        AI model through Google&rsquo;s Gemini API, OpenRouter, or Cloudflare Workers AI. These requests come from our
        server, not your browser, and carry no ID, IP address, or anything else about you; each provider handles them
        under its own terms.
      </p>
      <h2>Your choices</h2>
      <p>
        Because what we receive carries only random IDs, we can&rsquo;t look it up by your name. You can still ask us
        questions about your data, or ask us to delete something you sent, at <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>. We&rsquo;ll respond within
        45 days.
      </p>
      <h2>Children</h2>
      <p>
        Crate Digger is a general-audience game, not directed at children under 13, and doesn&rsquo;t ask anyone for
        personal information. If you believe a child typed personal information into a guess, contact us and we&rsquo;ll
        delete it.
      </p>
      <h2>Contact</h2>
      <p>
        Questions: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>
    </NotesPage>
  );
}
