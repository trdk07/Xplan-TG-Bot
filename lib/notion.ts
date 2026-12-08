import {
  qualificationFields,
  normalizeExchange,
  v2Enabled,
  v2Statuses,
  type QualificationFields,
} from "@/lib/membership-v2";
import { Client } from "@notionhq/client";
import { getRuntimeConfig } from "@/lib/config";
import { type MemberStatus, isReadableMemberStatus } from "@/lib/status";

export type Member = QualificationFields & {
  pageId: string;
  telegramUserId: string;
  telegramUsername: string;
  email: string;
  discordId: string;
  discordVerifiedAt: string | null;
  discordRole: string | null;
  status: MemberStatus;
  tags: string[];
  exchangeRegistered: boolean;
  exchangeName: string;
  exchangeUid: string;
  invitationEmailSent: boolean;
  uidSubmittedAt: string | null;
  inviteLink: string | null;
  inviteExpiresAt: string | null;
  groupJoinedAt: string | null;
  reviewDueAt: string | null;
  paymentDeadlineAt: string | null;
  paymentUidLast4: string;
  paymentProofFileId: string;
  paymentProofSubmittedAt: string | null;
  paidAt: string | null;
  subscriptionMonths: number | null;
  finalPnl: string;
  renewalStep: string;
  renewalReminderSentAt: string | null;
  renewalReminder3DaySentAt: string | null;
  renewalReminderDueAt: string | null;
  reminderFieldsAvailable?: boolean;
  lastBotCheckAt: string | null;
  lastBotMessage: string;
  kickReason: string;
  tradingView: string;
  /** Account bound before the last rebind, kept for payment reconciliation. */
  previousExchange?: string;
  previousExchangeUid?: string;
  /** When the application record was created in Notion (read-only). */
  createdAt?: string | null;
};

export type MemberPatch = Partial<
  // Discord fields are owned by the Discord bot and are read-only here.
  Omit<
    Member,
    | "pageId"
    | "discordId"
    | "discordVerifiedAt"
    | "discordRole"
    | "reminderFieldsAvailable"
    | "createdAt"
  >
>;

export const notionProperties = {
  telegramUserId: "Telegram User ID",
  telegramUsername: "Telegram Username",
  email: "email",
  discordId: "Discord_id",
  discordVerifiedAt: "Discord Verified At",
  discordRole: "Discord Role",
  status: "Status",
  tags: "Tags",
  exchangeRegistered: "Exchange Registered",
  exchangeName: "Exchange Name",
  exchangeUid: "Exchange UID",
  invitationEmailSent: "已送出邀請",
  uidSubmittedAt: "UID Submitted At",
  inviteLink: "Invite Link",
  inviteExpiresAt: "Invite Expires At",
  groupJoinedAt: "Group Joined At",
  reviewDueAt: "Review Due At",
  paymentDeadlineAt: "Payment Deadline At",
  paymentUidLast4: "Payment UID Last 4",
  paymentProofFileId: "Payment Proof File ID",
  paymentProofSubmittedAt: "Payment Proof Submitted At",
  paidAt: "Paid At",
  subscriptionMonths: "Subscription Months",
  finalPnl: "Final P/L",
  renewalStep: "Renewal Step",
  renewalReminderSentAt: "Renewal Reminder Sent At",
  renewalReminder3DaySentAt: "Renewal Reminder 3 Day Sent At",
  renewalReminderDueAt: "Renewal Reminder Due At",
  lastBotCheckAt: "Last Bot Check At",
  lastBotMessage: "Last Bot Message",
  kickReason: "Kick Reason",
  previousExchange: "Previous Exchange",
  previousExchangeUid: "Previous Exchange UID",
  tradingView: "TradingView",
} as const;

const legacyProperties = {
  telegramUsername: "TG 帳號",
  email: ["Email", "email", "E-mail", "電子郵件", "信箱", "Respondent Email"],
} as const;

type NotionPage = {
  id: string;
  created_time?: string;
  properties: Record<string, any>;
};

let client: Client | null = null;

const NOTION_TIMEOUT_MS = 20_000;
const NOTION_TIMEOUT_RETRIES = 2;

function isNotionTimeout(error: unknown) {
  return (
    (error as { code?: string } | null)?.code ===
      "notionhq_client_request_timeout" ||
    (error instanceof Error && /timed out/i.test(error.message))
  );
}

/**
 * The SDK retries rate limits and server errors but not its own request
 * timeout, so one slow response failed a member's whole daily check. Every
 * call used here is safe to repeat: reads, and updates that set fixed values.
 */
function retryTimeouts<Args extends unknown[], Result>(
  call: (...args: Args) => Promise<Result>,
) {
  return async (...args: Args): Promise<Result> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call(...args);
      } catch (error) {
        if (attempt >= NOTION_TIMEOUT_RETRIES || !isNotionTimeout(error))
          throw error;
      }
    }
  };
}

function rawClient() {
  if (!client) {
    client = new Client({
      auth: getRuntimeConfig().notionApiKey,
      timeoutMs: NOTION_TIMEOUT_MS,
    });
  }
  return client;
}

/** The Notion calls this module uses, each retried on a request timeout. */
function notion() {
  const raw = rawClient();
  return {
    pages: {
      retrieve: retryTimeouts(
        (args: Parameters<Client["pages"]["retrieve"]>[0]) =>
          raw.pages.retrieve(args),
      ),
      update: retryTimeouts(
        (args: Parameters<Client["pages"]["update"]>[0]) =>
          raw.pages.update(args),
      ),
    },
    dataSources: {
      query: retryTimeouts(
        (args: Parameters<Client["dataSources"]["query"]>[0]) =>
          raw.dataSources.query(args),
      ),
    },
  };
}

function richText(value: string | null | undefined) {
  return {
    rich_text: value ? [{ type: "text", text: { content: value } }] : [],
  };
}

function titleText(value: string | null | undefined) {
  return {
    title: value ? [{ type: "text", text: { content: value } }] : [],
  };
}

function dateValue(value: string | null | undefined) {
  return { date: value ? { start: value } : null };
}

function valueFromTextLikeProp(prop: any): string {
  if (!prop) return "";
  if (typeof prop.email === "string") return prop.email;
  if (typeof prop.phone_number === "string") return prop.phone_number;
  if (typeof prop.url === "string") return prop.url;
  if (prop.type === "email" && typeof prop.email === "string")
    return prop.email;
  if (Array.isArray(prop.rich_text)) {
    return prop.rich_text.map((item: any) => item.plain_text || "").join("");
  }
  if (Array.isArray(prop.title)) {
    return prop.title.map((item: any) => item.plain_text || "").join("");
  }
  return "";
}

function textProp(page: NotionPage, name: string): string {
  return valueFromTextLikeProp(page.properties[name]);
}

function firstTextProp(page: NotionPage, names: readonly string[]): string {
  for (const name of names) {
    const value = textProp(page, name);
    if (value) return value;
  }
  return "";
}

function dateProp(page: NotionPage, name: string): string | null {
  return page.properties[name]?.date?.start || null;
}

function checkboxProp(page: NotionPage, name: string): boolean {
  return Boolean(page.properties[name]?.checkbox);
}

function urlProp(page: NotionPage, name: string): string | null {
  return page.properties[name]?.url || null;
}

function statusProp(page: NotionPage): MemberStatus {
  const raw = page.properties[notionProperties.status]?.select?.name;
  // Unknown values must not accidentally unlock the initial invite flow.
  return isReadableMemberStatus(raw) ? raw : "denied";
}

function selectProp(page: NotionPage, name: string): string {
  return page.properties[name]?.select?.name || textProp(page, name);
}

function multiSelectProp(page: NotionPage, name: string): string[] {
  const prop = page.properties[name];
  if (!Array.isArray(prop?.multi_select)) return [];
  return prop.multi_select.map((item: any) => item.name || "").filter(Boolean);
}

export function mapNotionPageToMember(page: NotionPage): Member {
  return {
    ...Object.fromEntries(
      Object.entries(qualificationFields).map(([key, [name, type]]) => {
        const prop = page.properties[name];
        const value =
          type === "date"
            ? dateProp(page, name)
            : type === "number"
              ? (prop?.number ?? null)
              : type === "checkbox"
                ? prop?.checkbox === true
                : type === "select"
                  ? selectProp(page, name)
                  : textProp(page, name);
        return [key, value];
      }),
    ),
    qualificationFieldsAvailable: Object.values(qualificationFields).every(
      ([name, type]) => page.properties[name]?.type === type,
    ),
    pageId: page.id,
    telegramUserId: textProp(page, notionProperties.telegramUserId),
    telegramUsername:
      textProp(page, notionProperties.telegramUsername) ||
      textProp(page, legacyProperties.telegramUsername),
    email:
      textProp(page, notionProperties.email) ||
      firstTextProp(page, legacyProperties.email),
    discordId: textProp(page, notionProperties.discordId).trim(),
    discordVerifiedAt: dateProp(page, notionProperties.discordVerifiedAt),
    discordRole:
      page.properties[notionProperties.discordRole]?.select?.name?.trim() ||
      null,
    status: statusProp(page),
    tags: multiSelectProp(page, notionProperties.tags),
    exchangeRegistered: checkboxProp(page, notionProperties.exchangeRegistered),
    exchangeName: selectProp(page, notionProperties.exchangeName),
    exchangeUid: textProp(page, notionProperties.exchangeUid),
    invitationEmailSent: checkboxProp(
      page,
      notionProperties.invitationEmailSent,
    ),
    uidSubmittedAt: dateProp(page, notionProperties.uidSubmittedAt),
    inviteLink: urlProp(page, notionProperties.inviteLink),
    inviteExpiresAt: dateProp(page, notionProperties.inviteExpiresAt),
    groupJoinedAt: dateProp(page, notionProperties.groupJoinedAt),
    reviewDueAt: dateProp(page, notionProperties.reviewDueAt),
    paymentDeadlineAt: dateProp(page, notionProperties.paymentDeadlineAt),
    paymentUidLast4: textProp(page, notionProperties.paymentUidLast4),
    paymentProofFileId: textProp(page, notionProperties.paymentProofFileId),
    paymentProofSubmittedAt: dateProp(
      page,
      notionProperties.paymentProofSubmittedAt,
    ),
    paidAt: dateProp(page, notionProperties.paidAt),
    subscriptionMonths: (() => {
      const n = page.properties[notionProperties.subscriptionMonths]?.number;
      if (n != null) return n;
      const msg = textProp(page, notionProperties.lastBotMessage);
      const m = msg.match(/\((\d+) months?\)/);
      return m ? parseInt(m[1], 10) : null;
    })(),
    finalPnl: textProp(page, notionProperties.finalPnl),
    renewalStep: selectProp(page, notionProperties.renewalStep),
    renewalReminderSentAt: dateProp(
      page,
      notionProperties.renewalReminderSentAt,
    ),
    renewalReminder3DaySentAt: dateProp(
      page,
      notionProperties.renewalReminder3DaySentAt,
    ),
    renewalReminderDueAt: dateProp(page, notionProperties.renewalReminderDueAt),
    reminderFieldsAvailable: [
      notionProperties.renewalReminderSentAt,
      notionProperties.renewalReminder3DaySentAt,
      notionProperties.renewalReminderDueAt,
    ].every((name) => page.properties[name]?.type === "date"),
    lastBotCheckAt: dateProp(page, notionProperties.lastBotCheckAt),
    lastBotMessage: textProp(page, notionProperties.lastBotMessage),
    kickReason: textProp(page, notionProperties.kickReason),
    tradingView: textProp(page, notionProperties.tradingView),
    previousExchange: textProp(page, notionProperties.previousExchange),
    previousExchangeUid: textProp(page, notionProperties.previousExchangeUid),
    createdAt: page.created_time ?? null,
  };
}

export function normalizeTelegramUsername(
  value: string | null | undefined,
): string {
  if (!value) return "";
  return value
    .trim()
    .replace(/^https?:\/\/t\.me\//i, "")
    .replace(/^t\.me\//i, "")
    .replace(/^@/, "")
    .split(/[/?#\s]/)[0]
    .toLowerCase();
}

export function normalizeExchangeUid(value: string | null | undefined): string {
  return (value || "").trim().toLowerCase();
}

export function buildNotionProperties(patch: MemberPatch): Record<string, any> {
  if (
    patch.status !== undefined &&
    v2Enabled() &&
    !v2Statuses.some((status) => status === patch.status)
  ) {
    throw new Error("V2 Status writes must use one of the seven membership statuses.");
  }
  const props: Record<string, any> = {};

  if (patch.telegramUserId !== undefined) {
    props[notionProperties.telegramUserId] = richText(patch.telegramUserId);
  }
  if (patch.telegramUsername !== undefined) {
    props[notionProperties.telegramUsername] = titleText(
      patch.telegramUsername,
    );
  }
  if (patch.email !== undefined) {
    props[notionProperties.email] = { email: patch.email || null };
  }
  if (patch.status !== undefined) {
    props[notionProperties.status] = { select: { name: patch.status } };
  }
  if (patch.tags !== undefined) {
    props[notionProperties.tags] = {
      multi_select: patch.tags.map((name) => ({ name })),
    };
  }
  if (patch.exchangeRegistered !== undefined) {
    props[notionProperties.exchangeRegistered] = {
      checkbox: patch.exchangeRegistered,
    };
  }
  if (patch.exchangeName !== undefined) {
    props[notionProperties.exchangeName] = {
      select: patch.exchangeName ? { name: patch.exchangeName } : null,
    };
  }
  if (patch.exchangeUid !== undefined) {
    props[notionProperties.exchangeUid] = richText(patch.exchangeUid);
  }
  if (patch.invitationEmailSent !== undefined) {
    props[notionProperties.invitationEmailSent] = {
      checkbox: patch.invitationEmailSent,
    };
  }
  if (patch.uidSubmittedAt !== undefined) {
    props[notionProperties.uidSubmittedAt] = dateValue(patch.uidSubmittedAt);
  }
  if (patch.inviteLink !== undefined) {
    props[notionProperties.inviteLink] = { url: patch.inviteLink };
  }
  if (patch.inviteExpiresAt !== undefined) {
    props[notionProperties.inviteExpiresAt] = dateValue(patch.inviteExpiresAt);
  }
  if (patch.groupJoinedAt !== undefined) {
    props[notionProperties.groupJoinedAt] = dateValue(patch.groupJoinedAt);
  }
  if (patch.reviewDueAt !== undefined) {
    props[notionProperties.reviewDueAt] = dateValue(patch.reviewDueAt);
  }
  if (patch.paymentDeadlineAt !== undefined) {
    props[notionProperties.paymentDeadlineAt] = dateValue(
      patch.paymentDeadlineAt,
    );
  }
  if (patch.paymentUidLast4 !== undefined) {
    props[notionProperties.paymentUidLast4] = richText(patch.paymentUidLast4);
  }
  if (patch.paymentProofFileId !== undefined) {
    props[notionProperties.paymentProofFileId] = richText(
      patch.paymentProofFileId,
    );
  }
  if (patch.paymentProofSubmittedAt !== undefined) {
    props[notionProperties.paymentProofSubmittedAt] = dateValue(
      patch.paymentProofSubmittedAt,
    );
  }
  if (patch.paidAt !== undefined) {
    props[notionProperties.paidAt] = dateValue(patch.paidAt);
  }
  if (patch.subscriptionMonths !== undefined) {
    props[notionProperties.subscriptionMonths] = {
      number: patch.subscriptionMonths,
    };
  }
  if (patch.finalPnl !== undefined) {
    props[notionProperties.finalPnl] = richText(patch.finalPnl);
  }
  if (patch.renewalStep !== undefined) {
    props[notionProperties.renewalStep] = {
      select: patch.renewalStep ? { name: patch.renewalStep } : null,
    };
  }
  if (patch.renewalReminderSentAt !== undefined) {
    props[notionProperties.renewalReminderSentAt] = dateValue(
      patch.renewalReminderSentAt,
    );
  }
  if (patch.renewalReminder3DaySentAt !== undefined) {
    props[notionProperties.renewalReminder3DaySentAt] = dateValue(
      patch.renewalReminder3DaySentAt,
    );
  }
  if (patch.renewalReminderDueAt !== undefined) {
    props[notionProperties.renewalReminderDueAt] = dateValue(
      patch.renewalReminderDueAt,
    );
  }
  if (patch.lastBotCheckAt !== undefined) {
    props[notionProperties.lastBotCheckAt] = dateValue(patch.lastBotCheckAt);
  }
  if (patch.lastBotMessage !== undefined) {
    props[notionProperties.lastBotMessage] = richText(patch.lastBotMessage);
  }
  if (patch.kickReason !== undefined) {
    props[notionProperties.kickReason] = richText(patch.kickReason);
  }
  if (patch.previousExchange !== undefined) {
    props[notionProperties.previousExchange] = richText(patch.previousExchange);
  }
  if (patch.previousExchangeUid !== undefined) {
    props[notionProperties.previousExchangeUid] = richText(
      patch.previousExchangeUid,
    );
  }

  for (const [key, [name, type]] of Object.entries(qualificationFields)) {
    const value = (patch as Record<string, unknown>)[key];
    if (value === undefined) continue;
    props[name] =
      type === "date"
        ? dateValue(value as string | null)
        : type === "rich_text"
          ? richText(value as string)
          : type === "select"
            ? { select: value ? { name: value } : null }
            : { [type]: value };
  }
  return props;
}

async function existingNotionProperties(
  pageId: string,
  patch: MemberPatch,
): Promise<Record<string, any>> {
  const page = (await notion().pages.retrieve({
    page_id: pageId,
  })) as NotionPage;
  const existingProperties = page.properties || {};
  return Object.fromEntries(
    Object.entries(buildNotionProperties(patch)).filter(([name]) =>
      Object.prototype.hasOwnProperty.call(existingProperties, name),
    ),
  );
}

export async function updateMember(pageId: string, patch: MemberPatch) {
  const properties = buildNotionProperties(patch);
  try {
    await notion().pages.update({
      page_id: pageId,
      properties,
    });
  } catch (error) {
    const fallbackProperties = await existingNotionProperties(pageId, patch);
    // A reminder without its durable cycle markers would be sent repeatedly.
    for (const name of [
      ...Object.values(qualificationFields).map(([name]) => name),
      notionProperties.renewalReminderSentAt,
      notionProperties.renewalReminder3DaySentAt,
      notionProperties.renewalReminderDueAt,
    ]) {
      if (name in properties && !(name in fallbackProperties)) throw error;
    }
    if (
      Object.keys(fallbackProperties).length === Object.keys(properties).length
    ) {
      throw error;
    }
    if (!Object.keys(fallbackProperties).length) return;
    await notion().pages.update({
      page_id: pageId,
      properties: fallbackProperties,
    });
  }
}

export async function updateMemberExistingProperties(
  pageId: string,
  patch: MemberPatch,
): Promise<string[]> {
  const properties = await existingNotionProperties(pageId, patch);

  if (!Object.keys(properties).length) return [];

  await notion().pages.update({
    page_id: pageId,
    properties,
  });
  return Object.keys(properties);
}

export async function getMemberByPageId(
  pageId: string,
): Promise<Member | null> {
  const page = (await notion().pages.retrieve({
    page_id: pageId,
  })) as NotionPage;
  if (!page?.properties) return null;
  return mapNotionPageToMember(page);
}

export async function findMemberByTelegramId(
  telegramUserId: string,
): Promise<Member | null> {
  const config = getRuntimeConfig();
  const response = await notion().dataSources.query({
    data_source_id: config.notionDataSourceId,
    page_size: 2,
    filter: {
      property: notionProperties.telegramUserId,
      rich_text: { equals: telegramUserId },
    },
  } as any);
  const first =
    response.results.length === 1 && !response.has_more
      ? (response.results[0] as NotionPage)
      : null;
  return first ? mapNotionPageToMember(first) : null;
}

export async function findMemberByTelegramUsername(
  telegramUsername: string | null | undefined,
): Promise<Member | null> {
  const normalized = normalizeTelegramUsername(telegramUsername);
  if (!normalized) return null;

  const members = await listMembers();
  const matches = members.filter(
    (member) =>
      normalizeTelegramUsername(member.telegramUsername) === normalized,
  );
  return matches.length === 1 ? matches[0] : null;
}

export async function findMemberByExchangeUid(
  exchangeName: string,
  exchangeUid: string,
): Promise<Member | null> {
  const normalizedExchangeName =
    normalizeExchange(exchangeName) || exchangeName.trim().toLowerCase();
  const normalizedUid = normalizeExchangeUid(exchangeUid);
  if (!normalizedExchangeName || !normalizedUid) return null;
  const members = await listMembers();
  const matches = members.filter(
    (member) =>
      (normalizeExchange(member.exchangeName) ||
        member.exchangeName.trim().toLowerCase()) === normalizedExchangeName &&
      normalizeExchangeUid(member.exchangeUid) === normalizedUid,
  );
  return matches.length === 1 ? matches[0] : null;
}

export function memberMatchesQuery(member: Member, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [
    member.telegramUserId,
    member.telegramUsername,
    member.email,
    member.exchangeName,
    member.exchangeUid,
    member.tags.join(" "),
    member.finalPnl,
    member.renewalStep,
    member.status,
    member.kickReason,
  ]
    .join(" ")
    .toLowerCase()
    .includes(normalized);
}

export async function listMembers(options?: {
  status?: MemberStatus | "all";
  query?: string;
  limit?: number;
}): Promise<Member[]> {
  const config = getRuntimeConfig();
  const members: Member[] = [];
  let cursor: string | undefined;
  const cursors = new Set<string>();

  do {
    const response = await notion().dataSources.query({
      data_source_id: config.notionDataSourceId,
      page_size: Math.min(options?.limit || 100, 100),
      start_cursor: cursor,
    } as any);

    members.push(
      ...(response.results as NotionPage[]).map((page) =>
        mapNotionPageToMember(page),
      ),
    );
    if (
      response.has_more &&
      (!response.next_cursor || cursors.has(response.next_cursor))
    )
      throw new Error("Notion pagination incomplete");
    if (response.next_cursor) cursors.add(response.next_cursor);
    cursor = response.has_more ? response.next_cursor || undefined : undefined;
  } while (cursor && (!options?.limit || members.length < options.limit));

  const status = options?.status;
  const statusFiltered =
    status && status !== "all" && isReadableMemberStatus(status)
      ? members.filter((member) => member.status === status)
      : members;

  const query = options?.query?.trim().toLowerCase();
  const filtered = query
    ? statusFiltered.filter((member) => memberMatchesQuery(member, query))
    : statusFiltered;

  return filtered.slice(0, options?.limit || filtered.length);
}
