import { normalizeTelegramUsername, type Member } from "@/lib/notion";

export type DuplicateGroup = {
  /** What the records share. */
  kind: "Email" | "Telegram 帳號" | "Telegram ID";
  members: Member[];
};

/**
 * Records that look like the same person applying more than once. The website
 * refuses a second application for the same identity, so these come from manual
 * Notion edits or imports. Same exchange UID is reported separately by the job.
 */
export function duplicateApplicants(members: Member[]): DuplicateGroup[] {
  const keys: Array<[DuplicateGroup["kind"], (member: Member) => string]> = [
    ["Email", (member) => (member.email ?? "").trim().toLowerCase()],
    ["Telegram 帳號", (member) => normalizeTelegramUsername(member.telegramUsername)],
    ["Telegram ID", (member) => (member.telegramUserId ?? "").trim()],
  ];
  const groups: DuplicateGroup[] = [];
  const reported = new Set<string>();
  for (const [kind, keyOf] of keys) {
    const byKey = new Map<string, Member[]>();
    for (const member of members) {
      const key = keyOf(member);
      if (key) byKey.set(key, [...(byKey.get(key) ?? []), member]);
    }
    for (const same of byKey.values()) {
      if (same.length < 2) continue;
      // One pair of records is reported once, under the first field they share.
      const id = same.map((member) => member.pageId).sort().join("|");
      if (reported.has(id)) continue;
      reported.add(id);
      groups.push({ kind, members: same });
    }
  }
  return groups;
}
