import { formatDateTime } from "@/lib/dates";
import { escapeHtml } from "@/lib/bot/v2-messages";
import { exchangeLabel, normalizeExchange } from "@/lib/membership-v2";
import { qualificationCodeLabel } from "@/lib/qualification-labels";
import { UNVERIFIED_AFTER_DAYS } from "@/lib/unverified-applicants";

export type ReportResult = {
  pageId: string;
  label?: string;
  exchange?: string;
  unverifiedDays?: number;
  joined?: boolean;
  duplicate?: string;
  action: string;
  detail?: string;
};

type Issue = {
  title: string;
  fix: string;
  /** One root cause on the exchange side; not a per-member task. */
  systemic?: boolean;
  /** Passing glitch that the next run retries; nothing to do. */
  transient?: boolean;
  /** Only matters before the member joins; joined members keep their access. */
  onlyBeforeJoining?: boolean;
};

/** Codes that mean the exchange API call itself failed, not this member. */
const API_FAILURE = /^(upstream_http_\d{3}|upstream_rejected|upstream_unavailable|credentials_missing|operation_budget_exceeded)$/;

function exchangeName(raw = "") {
  const exchange = normalizeExchange(raw);
  return exchange ? exchangeLabel(exchange) : raw || "交易所";
}

/** The exchange/qualification code carried at the end of a job detail. */
function detailCode(detail: string) {
  return detail
    .replace(/^(Admission verification requires operator review|Volume verification):\s*/, "")
    .split(";")[0]
    .trim();
}

/** Plain-language reason and next step for a daily-job failure detail. */
export function describeDailyIssue(detail = "", exchange = ""): Issue {
  const code = detailCode(detail);
  if (/timed out|request_timeout/i.test(detail))
    return {
      transient: true,
      title: "Notion 暫時連線逾時",
      fix: "不用處理。這位會員今天沒有檢查到，明天的排程會自動再檢查一次。",
    };
  if (code === "mexc_referral_not_found")
    return {
      onlyBeforeJoining: true,
      title: "MEXC 回覆：這個 UID 不在你的推薦名單",
      fix: "可能是 UID 填錯、不是用你的連結註冊，或已經不在你名下，系統分不出是哪一種。這只影響「能不能免費入群」和「能不能用交易量升級」。要處理的話，請會員在 TG Bot 按「更換綁定交易所」填正確的帳號，或走付費。",
    };
  if (code.startsWith("歷史入金資料不足"))
    return {
      onlyBeforeJoining: true,
      title: "推薦關係已確認，但查不到滿 100 USDT 的入金紀錄",
      fix: "交易所只查得到一段期間內的入金，較早的入金查不到，不代表沒入金。你確認過他入金的話，到後台會員頁用「歷史入金人工覆核」核准，他之後就能用交易量升級。",
    };
  if (API_FAILURE.test(code))
    return {
      systemic: true,
      title: `${exchangeName(exchange)} API 查詢失敗：${qualificationCodeLabel(code)}`,
      fix: `這是系統問題，不是會員的問題，不用逐一處理。請學長檢查 ${exchangeName(exchange)} 的 API 金鑰與權限；修好後隔天會自動重查。已入群的會員不受影響。`,
    };
  if (detail.startsWith("Volume verification:"))
    return {
      title: "交易量查詢失敗（已保留上次成功的結果）",
      fix: "通常是交易所 API 暫時失敗，明天會自動重試；連續多天出現請學長檢查交易所 API 金鑰。",
    };
  if (detail.startsWith("Admission verification requires operator review:"))
    return {
      title: "入群資格（推薦關係／入金）需人工確認",
      fix: "到後台會員頁查看入金覆核原因，確認後用「歷史入金人工覆核」。",
    };
  if (/duplicate/i.test(detail))
    return {
      title: "交易所帳號重複（兩位會員綁了同一個 UID）",
      fix: "到 Notion 找出綁同一個 UID 的會員，確認正確的那位後，用後台「更換綁定交易所帳號」修正另一位。",
    };
  if (detail.includes("通知傳送結果不明"))
    return {
      title: "通知不確定有沒有送到",
      fix: "到後台首頁「待確認通知」確認後按「已處理」，系統就不會再提醒。",
    };
  if (detail.startsWith("Legacy payment evidence"))
    return {
      title: "舊付款紀錄需人工確認",
      fix: "到後台會員頁核對付款紀錄，必要時重新標記付款。",
    };
  if (/Notion (v2 |reminder )?fields missing/i.test(detail))
    return {
      title: "Notion 缺少系統欄位",
      fix: "請學長執行 Notion 欄位設定（membership:schema / notion:ensure-schema）。",
    };
  if (/changed_during|reset_during/.test(detail))
    return {
      title: "檢查時資料剛好被修改",
      fix: "不用處理，明天會自動重試。",
    };
  return { title: "其他錯誤", fix: `請學長查看。錯誤內容：${detail || "未知"}` };
}

/** Operator report grouped by problem, naming members by Telegram username. */
export function formatDailyReport(results: ReportResult[], now: Date) {
  const errors = results.filter((result) => result.action === "error");
  const unverified = results
    .filter((result) => typeof result.unverifiedDays === "number")
    .sort((a, b) => b.unverifiedDays! - a.unverifiedDays!);
  const duplicates = results.filter((result) => result.duplicate);
  // Report on its own only on the day someone crosses the threshold, so a
  // quiet system is not messaged every morning about the same old application.
  const newlyUnverified = unverified.some(
    (result) => result.unverifiedDays === UNVERIFIED_AFTER_DAYS,
  );
  if (!errors.length && !newlyUnverified && !duplicates.length) return null;
  type Group = { issue: Issue; todo: string[]; settled: string[] };
  const groups = new Map<string, Group>();
  for (const error of errors) {
    const issue = describeDailyIssue(error.detail, error.exchange);
    const group = groups.get(issue.title) ?? { issue, todo: [], settled: [] };
    // A member already in the group keeps their access whatever this check says.
    (issue.onlyBeforeJoining && error.joined ? group.settled : group.todo).push(
      error.label || error.pageId,
    );
    groups.set(issue.title, group);
  }
  const all = [...groups.values()];
  const personal = all.filter((g) => !g.issue.systemic && !g.issue.transient);
  const systemic = all.filter((g) => g.issue.systemic);
  const transient = all.filter((g) => g.issue.transient);
  const sum = (list: Group[], key: "todo" | "settled") =>
    list.reduce((total, group) => total + group[key].length, 0);
  const names = (list: string[], limit: number) =>
    escapeHtml(
      list.slice(0, limit).join("、") +
        (list.length > limit ? ` 等 ${list.length} 人` : ""),
    );
  const needsData = results.filter((result) => result.action === "needs_data");
  const checked = results.filter(
    (result) =>
      !["unverified_applicant", "duplicate_applicant"].includes(result.action),
  ).length;
  const settled = sum(personal, "settled");
  return [
    `⚠️ <b>每日會員檢查（${formatDateTime(now.toISOString())}）</b>`,
    `共檢查 ${checked} 人，需要你處理 ${sum(personal, "todo") + duplicates.length} 人${
      settled ? `；另有 ${settled} 位已在群內的會員資料待核對（不影響現有資格）` : ""
    }${
      systemic.length ? `；${sum(systemic, "todo")} 人受交易所 API 問題影響` : ""
    }`,
    ...(duplicates.length
      ? [
          "",
          `🔁【疑似重複報名】${duplicates.length} 組`,
          ...duplicates.map((result) => escapeHtml(result.duplicate!)),
          "→ 同一個人有兩筆以上的紀錄。請到 Notion 確認要保留哪一筆，把另一筆封存，避免資格和付款記在不同紀錄上。",
        ]
      : []),
    ...personal.flatMap(({ issue, todo, settled: done }) => [
      "",
      `【${issue.title}】${todo.length + done.length} 人`,
      ...(todo.length
        ? [`${issue.onlyBeforeJoining ? "尚未入群，需要處理：" : ""}${names(todo, PERSONAL_NAME_LIMIT)}`]
        : []),
      ...(done.length
        ? [`已在群內，可以不處理：${names(done, SETTLED_NAME_LIMIT)}`]
        : []),
      `→ ${escapeHtml(issue.fix)}`,
    ]),
    ...systemic.flatMap(({ issue, todo }) => [
      "",
      `🔧【${issue.title}】${todo.length} 人`,
      // One root cause: a long name list would only bury the real action.
      names(todo, SYSTEMIC_NAME_LIMIT),
      `→ ${escapeHtml(issue.fix)}`,
    ]),
    ...transient.flatMap(({ issue, todo }) => [
      "",
      `⏱【${issue.title}】${todo.length} 人：${names(todo, SYSTEMIC_NAME_LIMIT)}`,
      `→ ${escapeHtml(issue.fix)}`,
    ]),
    ...(unverified.length
      ? [
          "",
          `📋 有 ${unverified.length} 人填表超過 ${UNVERIFIED_AFTER_DAYS} 天還沒到機器人驗證（不算錯誤）：${names(
            unverified.map((result) => `${result.label || result.pageId}（${result.unverifiedDays} 天）`),
            UNVERIFIED_NAME_LIMIT,
          )}`,
          "→ 到後台首頁「已報名未驗證」查看聯絡方式，提醒他們到機器人按 /start。",
        ]
      : []),
    ...(needsData.length
      ? [
          "",
          `📝 另有 ${needsData.length} 人缺少交易所或 UID（已在 Notion 標記，不算錯誤）：${escapeHtml(
            needsData.map((result) => result.label || result.pageId).join("、"),
          )}`,
        ]
      : []),
  ].join("\n");
}

const SYSTEMIC_NAME_LIMIT = 5;
const UNVERIFIED_NAME_LIMIT = 10;
const PERSONAL_NAME_LIMIT = 30;
const SETTLED_NAME_LIMIT = 5;
