import { expect, test, type Page } from "@playwright/test";
import fixture from "./prompts.json";

const general = { prompts: fixture.general };

const PAGES = ["/", "/play/general", "/play/hiphop", "/play/pop", "/play/general/practice", "/privacy", "/accessibility"];

/**
 * Console errors on the page, minus network failures from /api (there's no database in this build).
 */
function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  return errors;
}

for (const path of PAGES) {
  test(`${path} loads without errors`, async ({ page }) => {
    const errors = watchErrors(page);
    const res = await page.goto(path);
    expect(res?.status()).toBe(200);
    await expect(page.locator("h1").first()).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("a daily round: a miss, then a landed answer, logged once", async ({ page }) => {
  const errors = watchErrors(page);
  const logged: unknown[] = [];
  await page.route("**/api/guess", async (route) => {
    logged.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true } });
  });
  // The back room calls Deezer and a model, which this test doesn't need and can't wait on (the judge
  // has its own tests): a guess off the list is a plain miss here.
  const judged: unknown[] = [];
  await page.route("**/api/judge", async (route) => {
    judged.push(route.request().postDataJSON());
    await route.fulfill({ json: { verdict: "wrong" } });
  });

  await page.goto("/play/general");
  await page.getByRole("button", { name: "Drop the needle" }).click();
  const input = page.getByPlaceholder("Dig for something rare…");
  await expect(input).toBeVisible();

  // The cover sets the prompt in capitals with CSS, so compare without case.
  const key = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const text = key(await page.locator("h1, h2").first().innerText());
  const prompt = general.prompts.find((p) => key(p.text) === text);
  expect(prompt, `prompt for "${text}"`).toBeTruthy();

  await input.fill("zzqx not a record");
  await input.press("Enter");
  await expect(page.getByText(/isn.t in this crate/)).toBeVisible();
  expect(judged).toEqual([{ promptId: prompt!.id, guess: "zzqx not a record" }]);

  await input.fill(prompt!.answers[0].name);
  await input.press("Enter");
  await expect.poll(() => logged.length).toBe(1);
  expect(logged[0]).toMatchObject({ promptId: prompt!.id, matched: prompt!.answers[0].name, misses: ["zzqx not a record"] });
  expect(errors).toEqual([]);
});

/** Starts a practice round with /api/judge answering "slow one" only when released, and anything else at once. */
async function judgedRound(page: Page, reply: object) {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  await page.route("**/api/judge", async (route) => {
    if (route.request().postDataJSON().guess === "slow one") await gate;
    await route.fulfill({ json: reply });
  });
  await page.goto("/play/general/practice");
  await page.getByRole("button", { name: "Drop the needle" }).click();
  return { input: page.getByPlaceholder("Dig for something rare…"), release };
}

test("the round goes on while a guess is checked", async ({ page }) => {
  const { input, release } = await judgedRound(page, { verdict: "wrong" });
  await input.fill("slow one");
  await input.press("Enter");
  await expect(page.getByText("Checking “slow one”…")).toBeVisible();
  await expect(input).toHaveValue("");
  await input.fill("zzqx quick miss");
  await input.press("Enter");
  await expect(page.getByText(/quick miss” isn.t in this crate/)).toBeVisible();

  await expect(page.locator("form .shake")).toBeVisible();

  await input.fill("half typed");
  release();
  await expect(page.getByText(/Tried: zzqx quick miss · slow one/)).toBeVisible();
  await expect(input).toHaveValue("half typed");
  await expect(input).toBeFocused();
});

test("a guess that couldn't be checked can be sent again and isn't a miss", async ({ page }) => {
  const { input, release } = await judgedRound(page, { verdict: "busy" });
  await input.fill("zzqx unlucky");
  await input.press("Enter");
  await expect(page.getByText("“zzqx unlucky” couldn’t be checked just now. Send it again.")).toBeVisible();
  await expect(input).toHaveValue("zzqx unlucky");
  await expect(page.getByText(/Tried:/)).toBeHidden();

  await input.fill("slow one");
  await input.press("Enter");
  await expect(page.getByText("Checking “slow one”…")).toBeVisible();
  await input.fill("half typed");
  release();
  await expect(page.getByText(/slow one” couldn.t be checked/)).toBeVisible();
  await expect(input).toHaveValue("half typed");

  await page.unroute("**/api/judge");
  await page.route("**/api/judge", (route) => route.fulfill({ json: { verdict: "correct", answer: { name: "Zzqx Unlucky", tier: "b-side" } } }));
  await input.fill("zzqx unlucky");
  await input.press("Enter");
  await expect(page.getByRole("status").getByText("+60")).toBeVisible();
});

test("a judged look-alike asks before it lands, and no means no", async ({ page }) => {
  const { input } = await judgedRound(page, { verdict: "correct", answer: { name: "Zzbilly", tier: "b-side" } });
  await input.fill("zzsilly");
  await input.press("Enter");
  await expect(page.getByRole("alertdialog")).toContainText("Zzbilly");
  await page.keyboard.press("Escape");
  await expect(page.getByText(/zzsilly” isn.t in this crate/)).toBeVisible();

  await input.fill("zzsilly");
  await input.press("Enter");
  await page.getByRole("button", { name: "Yes, dig it" }).click();
  await expect(page.getByRole("status").getByText("+60")).toBeVisible();
});

test("the clock stops while a guess is checked, and the guess still counts", async ({ page }) => {
  await page.clock.install();
  const { input, release } = await judgedRound(page, { verdict: "correct", answer: { name: "Slow One", tier: "b-side" } });
  await expect(input).toBeVisible();
  await page.clock.fastForward(27_000);
  await input.fill("slow one");
  await input.press("Enter");
  await expect(page.getByText("Checking “slow one”…")).toBeVisible();
  await expect(page.getByText("The clock’s stopped")).toBeVisible();
  // Past the end of the round, but inside the 4.5 seconds the browser gives a check.
  await page.clock.fastForward(4_000);
  await expect(page.getByText("Checking “slow one”…")).toBeVisible();
  release();
  await expect(page.getByRole("status").getByText("+60")).toBeVisible();
});

for (const path of ["/privacy", "/accessibility"]) {
  test(`${path} gives a contact address, not a placeholder`, async ({ page }) => {
    await page.goto(path);
    const mail = page.locator('a[href^="mailto:"]').first();
    await expect(mail).toBeVisible();
    expect(await mail.getAttribute("href")).toMatch(/^mailto:[^@\s]+@[^@\s]+\.[a-z]+$/);
    expect(await page.locator("main").innerText()).not.toMatch(/\[[^\]]*\]/);
  });
}
