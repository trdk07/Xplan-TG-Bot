import { expect, it } from "vitest";
import { duplicateApplicants } from "@/lib/duplicate-applicants";

const member = (pageId: string, patch: Record<string, unknown>) =>
  ({ pageId, email: "", telegramUsername: "", telegramUserId: "", ...patch }) as any;

it("finds records sharing an email, Telegram username or Telegram ID", () => {
  const groups = duplicateApplicants([
    member("a", { email: "Same@Mail.com", telegramUsername: "@one" }),
    member("b", { email: " same@mail.com", telegramUsername: "two" }),
    member("c", { telegramUsername: "@Three", telegramUserId: "9" }),
    member("d", { telegramUsername: "three" }),
    member("e", { telegramUserId: "9" }),
    member("f", { email: "alone@mail.com" }),
  ]);
  expect(groups.map((g) => [g.kind, g.members.map((m) => m.pageId)])).toEqual([
    ["Email", ["a", "b"]],
    ["Telegram 帳號", ["c", "d"]],
    ["Telegram ID", ["c", "e"]],
  ]);
});
it("reports one pair once and ignores blank fields", () => {
  const groups = duplicateApplicants([
    member("a", { email: "x@mail.com", telegramUsername: "same" }),
    member("b", { email: "x@mail.com", telegramUsername: "@same" }),
    member("c", {}),
    member("d", {}),
  ]);
  expect(groups).toHaveLength(1);
});
