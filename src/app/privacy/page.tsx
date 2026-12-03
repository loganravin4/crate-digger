import type { Metadata } from "next";
import { NotesPage } from "@/components/NotesPage";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Crate Digger stores: your game progress and stats, in your own browser, plus the guesses and prompt reports sent to improve the game.",
  alternates: { canonical: "/privacy" },
};

// Draft: have a lawyer review before launch. Contact details are placeholders.
export default function PrivacyPage() {
  return (
    <NotesPage title="Privacy" updated="December 2, 2026">
      <p>
        Crate Digger has no accounts, no ads, no third-party analytics, and no tracking across sites. We don&rsquo;t
        collect, sell, or share personal information.
      </p>
      <h2>What&rsquo;s stored, and where</h2>
      <p>
        Your answers for today&rsquo;s sets, your stats (games played, streak, best score), and the clock setting are saved in
        your browser&rsquo;s local storage so you can pick up where you left off. Your stats and settings never leave your
        device. Clear your browser&rsquo;s site data to delete them.
      </p>
      <h2>Your guesses</h2>
      <p>
        After each round of a daily set, we receive the prompt, the date, the answer you landed (if any), and the guesses
        that weren&rsquo;t on the list, with a random ID your browser makes up so one device counts once. We use them to
        see which answers players find and which correct answers our lists are missing. The ID isn&rsquo;t linked to you or
        to anything else. Practice rounds aren&rsquo;t sent.
      </p>
      <h2>Reporting a prompt</h2>
      <p>
        If you tap &ldquo;Report this prompt&rdquo; on your results, we receive which prompt you reported and the same random
        ID, so one device counts once. Nothing is sent unless you tap the button.
      </p>
      <h2>Sharing results</h2>
      <p>
        &ldquo;Share the tracklist&rdquo; copies a short text summary to your clipboard or opens your device&rsquo;s share
        sheet. Nothing is sent to us.
      </p>
      <h2>Hosting</h2>
      <p>
        Like any website, the host that serves these pages may keep standard request logs (such as IP address and browser
        type) for security and reliability.
      </p>
      <h2>Children</h2>
      <p>Crate Digger is a general-audience game and doesn&rsquo;t knowingly collect information from anyone.</p>
      <h2>Contact</h2>
      <p>Questions: [contact email].</p>
    </NotesPage>
  );
}
