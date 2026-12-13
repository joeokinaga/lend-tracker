import { expect, test } from "@playwright/test";

// The main flow, as a person does it: log in, register a loan, see it in the list, mark it
// returned. The login is the test-only one (`/?testUser=<name>`, development builds only).

/** A user name nobody else in this run has (the database is shared by all tests of a run). */
const newUser = () => `e2e-${crypto.randomUUID().slice(0, 8)}`;
const daysFromToday = (days: number) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

test("log in, register a loan, see it in the list, mark it returned", async ({ page }) => {
  const user = newUser();
  const borrower = `相手${user.slice(-4)}`;

  // Log in
  await page.goto(`/?testUser=${user}`);
  await expect(page.getByText(`${user}さん、こんにちは。`)).toBeVisible();
  await expect(page.getByText("未返却の貸し借りはありません。")).toBeVisible();

  // Register
  await page.getByRole("link", { name: "貸し借りを登録する" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.getByLabel("相手（必須）").selectOption({ label: "＋ 新しい相手を追加する" });
  await page.getByLabel("新しい相手の呼び名（必須）").fill(borrower);
  await page.getByLabel("貸した", { exact: true }).check();
  await page.getByLabel("金額（円）（必須）").fill("3000");
  await page.getByLabel("貸した日（必須）").fill(daysFromToday(-1));
  await page.getByLabel("返却期限（任意）").fill(daysFromToday(6));
  await page.getByRole("button", { name: "登録する" }).click();

  // It is in the list
  await expect(page.getByText("登録しました。")).toBeVisible();
  const list = page.getByRole("region", { name: "貸し借りの記録" });
  await expect(list.getByRole("heading", { name: borrower })).toBeVisible();
  await expect(list.getByText("3,000円", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /未返却（1件）/ })).toBeVisible();

  // Mark it returned (the dialog asks first)
  await list.getByRole("button", { name: /を返却済みにする$/ }).click();
  const dialog = page.getByRole("dialog", { name: "返却済みにしますか？" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "返却済みにする" }).click();
  await expect(page.getByText("返却済みにしました。")).toBeVisible();
  await expect(page.getByText("未返却の貸し借りはありません。")).toBeVisible();

  // It moved to the returned tab, and can be put back
  await page.getByRole("button", { name: /返却済み（1件）/ }).click();
  await expect(list.getByText("3,000円", { exact: true })).toBeVisible();
  await expect(list.getByRole("button", { name: /を未返却に戻す$/ })).toBeVisible();
});

test("a loan stays after a reload (it is saved on the server, not in the page)", async ({
  page,
}) => {
  const user = newUser();
  await page.goto(`/?testUser=${user}`);
  await page.getByRole("link", { name: "貸し借りを登録する" }).click();
  await page.getByLabel("相手（必須）").selectOption({ label: "＋ 新しい相手を追加する" });
  await page.getByLabel("新しい相手の呼び名（必須）").fill("保存の確認");
  await page.getByLabel("借りた", { exact: true }).check();
  await page.getByLabel("金額（円）（必須）").fill("1200");
  await page.getByLabel("貸した日（必須）").fill(daysFromToday(0));
  await page.getByRole("button", { name: "登録する" }).click();
  await expect(page.getByText("登録しました。")).toBeVisible();

  await page.reload();
  await expect(page.getByText(`${user}さん、こんにちは。`)).toBeVisible();
  await expect(page.getByRole("heading", { name: "保存の確認" })).toBeVisible();
  await expect(page.getByText("1,200円", { exact: true })).toBeVisible();
});

test("another person does not see the loan (each user has only their own data)", async ({
  page,
  browser,
}) => {
  const owner = newUser();
  await page.goto(`/?testUser=${owner}`);
  await page.getByRole("link", { name: "貸し借りを登録する" }).click();
  await page.getByLabel("相手（必須）").selectOption({ label: "＋ 新しい相手を追加する" });
  await page.getByLabel("新しい相手の呼び名（必須）").fill("見えない相手");
  await page.getByLabel("貸した", { exact: true }).check();
  await page.getByLabel("金額（円）（必須）").fill("7777");
  await page.getByLabel("貸した日（必須）").fill(daysFromToday(0));
  await page.getByRole("button", { name: "登録する" }).click();
  await expect(page.getByText("7,777円", { exact: true })).toBeVisible();

  const other = await browser.newContext({
    locale: "ja-JP",
    viewport: { width: 390, height: 844 },
  });
  const otherPage = await other.newPage();
  await otherPage.goto(`/?testUser=${newUser()}`);
  await expect(otherPage.getByText("未返却の貸し借りはありません。")).toBeVisible();
  await expect(otherPage.getByText("7,777円", { exact: true })).toHaveCount(0);
  await expect(otherPage.getByText("見えない相手")).toHaveCount(0);
  await other.close();
});

test("the privacy policy can be read without logging in", async ({ page }) => {
  await page.goto("/#/privacy");
  await expect(page.getByRole("heading", { level: 1, name: "プライバシーポリシー" })).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 2, name: "5. 保存する期間と、削除の方法" }),
  ).toBeVisible();
});
