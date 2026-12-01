import { beforeEach, afterEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  write: vi.fn(),
  send: vi.fn(),
  approve: vi.fn(),
  decline: vi.fn(),
  revoke: vi.fn(),
  invite: vi.fn(),
  unban: vi.fn(),
  answer: vi.fn(),
  recheck: vi.fn(),
}));
vi.mock("@/lib/notion", () => ({
  findMemberByTelegramId: mocks.read,
  updateMember: mocks.write,
}));
vi.mock("@/lib/telegram", () => ({
  sendMessage: mocks.send,
  approveChatJoinRequest: mocks.approve,
  declineChatJoinRequest: mocks.decline,
  revokeChatInviteLink: mocks.revoke,
  createChatInviteLink: mocks.invite,
  unbanChatMember: mocks.unban,
  answerCallbackQuery: mocks.answer,
}));
vi.mock("@/lib/qualification", () => ({
  recheckQualifications: mocks.recheck,
}));
vi.mock("@/lib/config", () => ({
  getRuntimeConfig: () => ({ teacherTelegramUid: "1" }),
}));
vi.mock("@/lib/evidence-store", () => ({
  getEvidenceStore: async () => ({
    deliverOnce: async (_key: string, send: () => Promise<unknown>) => {
      await send();
      return "sent";
    },
  }),
}));
import {
  handleV2Exchange,
  handleV2RulesAck,
  handleV2Start,
  handleV2Uid,
} from "@/lib/bot/v2";
import { RULES_ACK_CALLBACK, discordGuideMessage } from "@/lib/bot/v2-messages";
import {
  createInviteForMember as createV2Invite,
  unknownApplicantMessage,
} from "@/lib/bot/invite";
import { handleJoinRequest as handleV2Join } from "@/lib/bot/handlers/membership";
const now = new Date("2026-10-28T01:00:00Z");
const member = {
  pageId: "p",
  telegramUserId: "123",
  status: "free",
  exchangeName: "Bitget",
  exchangeUid: "001234",
  admissionVerifiedAt: "2026-01-01",
  inviteLink: "https://t.me/test",
  inviteExpiresAt: "2026-10-29",
  groupJoinedAt: null,
} as any;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("MEMBERSHIP_POLICY_V2_ENABLED", "true");
  mocks.invite.mockResolvedValue({ invite_link: "https://t.me/new" });
  process.env.DISCORD_INVITE_URL = "https://discord.gg/example";
});
it("creates a short-lived invite without changing membership tier", async () => {
  await createV2Invite(member, 123, now);
  expect(mocks.write).toHaveBeenCalledWith(
    "p",
    expect.objectContaining({ onboardingStep: "join_pending" }),
  );
  expect(mocks.write.mock.calls[0][1]).not.toHaveProperty("status");
});
it("rejects unqualified first admission", async () => {
  await createV2Invite({ ...member, admissionVerifiedAt: null }, 123, now);
  expect(mocks.invite).not.toHaveBeenCalled();
});
it("approves identity-bound admission and sends Discord link without a trial deadline", async () => {
  mocks.read.mockResolvedValue(member);
  await handleV2Join(
    {
      chat: { id: 1 },
      from: { id: 123 },
      user_chat_id: 123,
      invite_link: { invite_link: member.inviteLink },
    } as any,
    now,
  );
  expect(mocks.approve).toHaveBeenCalledWith(123);
  expect(mocks.write).toHaveBeenCalledWith(
    "p",
    expect.objectContaining({ onboardingStep: "joined" }),
  );
  expect(mocks.write.mock.calls[0][1]).not.toHaveProperty("reviewDueAt");
  expect(mocks.send).toHaveBeenCalledWith(
    123,
    expect.stringContaining("discord.gg/example"),
    [
      [{ text: "我要付費升級", callback_data: "payment:upgrade" }],
      [{ text: "更換綁定交易所", callback_data: "rebind:start" }],
    ],
  );
});
it("does not query an account different from the registration record", async () => {
  await handleV2Uid(member, { chat: { id: 123 }, text: "999999" } as any, now);
  expect(mocks.recheck).not.toHaveBeenCalled();
});

it.each([false, true])("offers Ourbit referral onboarding only with its admission switch (%s)", async (enabled) => {
  vi.stubEnv("OURBIT_ADMISSION_ENABLED", String(enabled));
  const ourbit = { ...member, exchangeName: "Ourbit", admissionVerifiedAt: null, inviteLink: null };
  await handleV2Start(ourbit, { chat: { id: 123 } } as any, now);
  const [, text, keyboard] = mocks.send.mock.calls[0];
  if (enabled) {
    expect(text).toContain("Ourbit");
    expect(keyboard[0][0].callback_data).toBe(RULES_ACK_CALLBACK);
    await handleV2RulesAck({ id: "q", from: { id: 123 } } as any, ourbit, now);
    expect(mocks.send.mock.calls.at(-1)![2][0]).toContainEqual({
      text: "Ourbit", callback_data: "exchange:confirm:ourbit",
    });
  } else {
    expect(keyboard[0][0].callback_data).toBe("payment:upgrade");
  }
});

it("shows the admission rules before asking for an exchange", async () => {
  await handleV2Start(
    { ...member, admissionVerifiedAt: null, inviteLink: null },
    { chat: { id: 123 } } as any,
    now,
  );
  const [, text, keyboard] = mocks.send.mock.calls[0];
  expect(text).toContain("100 USDT");
  expect(text).toContain("提領或轉走都不影響資格");
  expect(text).toContain("200,000 USDT");
  expect(keyboard[0][0]).toMatchObject({ callback_data: RULES_ACK_CALLBACK });
  expect(keyboard[1][0]).toMatchObject({ callback_data: "payment:upgrade" });
  expect(keyboard[2][0]).toEqual({
    text: "查看交易所推薦註冊連結",
    url: "https://x-plan-sage.vercel.app/apply",
  });
  expect(text).toContain("不用重填");
});
it("asks for the exchange only after the rules are acknowledged", async () => {
  await handleV2RulesAck(
    { id: "q", from: { id: 123 } } as any,
    { ...member, admissionVerifiedAt: null, inviteLink: null },
    now,
  );
  const [, text, keyboard] = mocks.send.mock.calls[0];
  expect(text).toContain("步驟 1／2");
  expect(keyboard[0].map((b: any) => b.callback_data)).toEqual([
    "exchange:confirm:mexc",
    "exchange:confirm:bitget",
    "exchange:confirm:okx",
  ]);
  expect(mocks.invite).not.toHaveBeenCalled();
});
it("does not restart onboarding for a blocked member", async () => {
  await handleV2RulesAck(
    { id: "q", from: { id: 123 } } as any,
    { ...member, status: "suspended" },
    now,
  );
  expect(mocks.answer).toHaveBeenCalledWith("q", expect.any(String), true);
  expect(mocks.send).not.toHaveBeenCalled();
});
it("explains where to find the UID after the exchange is confirmed", async () => {
  await handleV2Exchange(
    { id: "q", from: { id: 123 }, data: "exchange:confirm:bitget" } as any,
    member,
  );
  expect(mocks.send).toHaveBeenCalledWith(
    123,
    expect.stringContaining("UID 在哪裡"),
  );
});
it("tells the member which details the Discord form will ask for", () => {
  const text = discordGuideMessage(
    { ...member, email: "a&b@example.com" },
    "intro",
  );
  expect(text).toContain("discord.gg/example");
  expect(text).toContain("探索者");
  expect(text).toContain("交易所：Bitget");
  expect(text).toContain("UID：001234");
  expect(text).toContain("Email：a&amp;b@example.com");
});

it("offers the application form again to applicants missing from Notion", () => {
  const { text, keyboard } = unknownApplicantMessage("@new_user");
  expect(text).toContain("<b>@new_user</b>");
  expect(text).toContain("請不要重新填寫");
  expect(text).toContain("付費加入");
  expect(text).toContain("填你自己的交易所和 UID");
  expect(keyboard[0][0]).toEqual({
    text: "前往報名頁（註冊＋填表）",
    url: "https://x-plan-sage.vercel.app/apply",
  });
  expect(keyboard[1][0].text).toBe("聯絡小夏");
});
it("asks applicants without a Telegram username to set one first", () => {
  vi.stubEnv("APPLICATION_FORM_URL", "https://example.com/form");
  const { text, keyboard } = unknownApplicantMessage("");
  expect(text).toContain("設定 → 使用者名稱");
  expect(keyboard[0][0].url).toBe("https://example.com/form");
});

it("points members who failed admission to the registration guide", async () => {
  mocks.recheck.mockResolvedValue({ ...member, admissionVerifiedAt: null, onboardingStep: "collecting_info" });
  await handleV2Uid({ ...member, admissionVerifiedAt: null }, { chat: { id: 123 }, text: "001234" } as any, now);
  const [, text, keyboard] = mocks.send.mock.calls.at(-1)!;
  // The website refuses a different second submission (409); switch via rebind.
  expect(text).toContain("不用重新填報名表");
  expect(text).toContain("改用付費訂閱加入");
  expect(keyboard[0][0].callback_data).toBe("payment:upgrade");
  expect(keyboard[1][0].url).toBe("https://x-plan-sage.vercel.app/apply");
  expect(keyboard[2][0].callback_data).toBe("rebind:start");
  expect(keyboard[3][0].text).toBe("聯絡小夏");
});

it("treats a mistyped command as a command, not a UID attempt", async () => {
  await handleV2Uid({ ...member, admissionVerifiedAt: null }, { chat: { id: 123 }, text: "/star" } as any, now);
  expect(mocks.recheck).not.toHaveBeenCalled();
  const [, text, keyboard] = mocks.send.mock.calls.at(-1)!;
  expect(text).toContain("/start");
  expect(text).not.toContain("UID 必須");
  expect(keyboard[0][0].callback_data).toBe("payment:upgrade");
});

it("offers the paid subscription when the UID does not match", async () => {
  await handleV2Uid({ ...member, admissionVerifiedAt: null }, { chat: { id: 123 }, text: "999999" } as any, now);
  const [, text, keyboard] = mocks.send.mock.calls.at(-1)!;
  expect(text).toContain("UID 必須");
  expect(keyboard[0][0].callback_data).toBe("rebind:start");
  expect(keyboard[1][0].callback_data).toBe("payment:upgrade");
});

it("offers the paid subscription while admission waits for assistant review", async () => {
  mocks.recheck.mockResolvedValue({ ...member, admissionVerifiedAt: null, onboardingStep: "needs_review" });
  await handleV2Uid({ ...member, admissionVerifiedAt: null }, { chat: { id: 123 }, text: "001234" } as any, now);
  const [, text, keyboard] = mocks.send.mock.calls.at(-1)!;
  expect(text).toContain("已列入助理覆核");
  expect(keyboard[0][0].callback_data).toBe("payment:upgrade");
  expect(keyboard.at(-1)[0].text).toBe("聯絡小夏");
});

const bybit = {
  ...member,
  exchangeName: "Bybit",
  exchangeUid: "52587006",
  admissionVerifiedAt: null,
  inviteLink: null,
  inviteExpiresAt: null,
};
const paidFacts = {
  status: "active_paid",
  paidAt: "2026-10-27T00:00:00Z",
  reviewDueAt: "2026-11-27T00:00:00Z",
};
it("tells a member on another exchange up front that joining is by paid subscription", async () => {
  await handleV2Start(bybit, { chat: { id: 123 } } as any, now);
  const [, text, keyboard] = mocks.send.mock.calls[0];
  expect(text).toContain("你報名的交易所是 Bybit");
  expect(text).toContain("付費訂閱");
  expect(text).not.toContain("我了解，開始驗證");
  expect(keyboard[0][0]).toEqual({
    text: "不註冊，直接付費加入",
    callback_data: "payment:upgrade",
  });
  expect(keyboard[1][0].text).toBe("查看交易所推薦註冊連結");
  expect(keyboard[2][0].callback_data).toBe("rebind:start");
});
it("still shows the free-admission rules to a member on a supported exchange", async () => {
  await handleV2Start(
    { ...member, admissionVerifiedAt: null, inviteLink: null },
    { chat: { id: 123 } } as any,
    now,
  );
  const [, text, keyboard] = mocks.send.mock.calls[0];
  expect(text).toContain("入群規則");
  // Own account outside our referral: prefer re-registering, otherwise pay.
  expect(text).toContain("建議：改用推薦連結註冊一個新帳號");
  expect(text).toContain("不想重新註冊");
  expect(keyboard.map((row: any) => row[0].text)).toEqual([
    "我了解，開始驗證",
    "不註冊，直接付費加入",
    "查看交易所推薦註冊連結",
    "更換綁定交易所",
  ]);
});
it("tells other-exchange members which option to pick on Discord", () => {
  const text = discordGuideMessage({ ...bybit, email: "a@example.com" } as any, "intro");
  expect(text).toContain("交易所請選「<b>其他交易所（直接付費會員）</b>」");
  expect(text).toContain("交易所：選「其他交易所」（你報名的是 Bybit）");
  expect(discordGuideMessage(member, "intro")).not.toContain("其他交易所（直接付費會員）");
});
it("offers payment or rebind when free verification is impossible for the exchange", async () => {
  await handleV2RulesAck({ id: "q", from: { id: 123 } } as any, bybit, now);
  const [, text, keyboard] = mocks.send.mock.calls.at(-1)!;
  expect(text).toContain("目前無法自動審核免費入群");
  expect(keyboard.map((row: any) => row[0].text)).toEqual([
    "不註冊，直接付費加入",
    "查看交易所推薦註冊連結",
    "更換綁定交易所",
    "聯絡小夏",
  ]);
});
it("invites an approved paying member without referral or deposit verification", async () => {
  await handleV2Start({ ...bybit, ...paidFacts }, { chat: { id: 123 } } as any, now);
  expect(mocks.invite).toHaveBeenCalled();
  expect(mocks.send.mock.calls.at(-1)![1]).toContain("https://t.me/new");
});
it("does not invite an unpaid or expired member who was never verified", async () => {
  await createV2Invite(bybit, 123, now);
  await createV2Invite(
    { ...bybit, ...paidFacts, reviewDueAt: "2026-10-27T12:00:00Z" },
    123,
    now,
  );
  expect(mocks.invite).not.toHaveBeenCalled();
});
it("approves the join request of a paying member on another exchange", async () => {
  mocks.read.mockResolvedValue({
    ...bybit,
    ...paidFacts,
    inviteLink: "https://t.me/paid",
    inviteExpiresAt: "2026-10-29",
  });
  await handleV2Join(
    {
      chat: { id: 1 },
      from: { id: 123 },
      user_chat_id: 123,
      invite_link: { invite_link: "https://t.me/paid" },
    } as any,
    now,
  );
  expect(mocks.approve).toHaveBeenCalledWith(123);
});

it("shows the rules instead of a stale invite link once the member may no longer join", async () => {
  const stale = { ...bybit, inviteLink: "https://t.me/old", inviteExpiresAt: "2026-10-29" };
  await handleV2Start(stale, { chat: { id: 123 } } as any, now);
  const [, text, keyboard] = mocks.send.mock.calls[0];
  expect(text).not.toContain("https://t.me/old");
  expect(keyboard[0][0].callback_data).toBe("payment:upgrade");
  mocks.send.mockClear();
  await handleV2Start({ ...stale, ...paidFacts }, { chat: { id: 123 } } as any, now);
  expect(mocks.send.mock.calls[0][1]).toContain("https://t.me/old");
});

afterEach(() => vi.unstubAllEnvs());
