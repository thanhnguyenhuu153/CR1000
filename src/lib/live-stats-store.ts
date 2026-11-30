import { getSupabaseServerClient } from "./supabase";
import { cr7CareerSummary } from "@/data/cr7-stats";

export interface LiveStatsRecord {
  totalGoals: number;
  totalMatches: number;
  lastMatchNote?: string;
  syncedEventIds?: string[];
  updatedAt: string;
  source: "default" | "memory" | "supabase" | "auto_sync";
}

const BASELINE_CUTOFF_ISO = "2026-11-29T00:00:00Z";
let memoryStats: LiveStatsRecord | null = null;

export async function getLiveStats(): Promise<LiveStatsRecord> {
  const baseline: LiveStatsRecord = {
    totalGoals: cr7CareerSummary.totalGoals,
    totalMatches: cr7CareerSummary.totalMatches,
    syncedEventIds: [],
    updatedAt: new Date().toISOString(),
    source: "default",
  };

  let best = memoryStats && memoryStats.totalGoals >= baseline.totalGoals ? memoryStats : baseline;

  try {
    const supabase = getSupabaseServerClient();
    if (supabase) {
      const { data, error } = await supabase
        .from("site_settings")
        .select("value, updated_at")
        .eq("key", "cr7_live_stats")
        .maybeSingle();

      if (!error && data?.value) {
        const dbGoals = Number(data.value.totalGoals) || 0;
        const dbSynced = Array.isArray(data.value.syncedEventIds)
          ? data.value.syncedEventIds.map(String)
          : undefined;
        if (dbGoals >= best.totalGoals) {
          best = {
            totalGoals: dbGoals,
            totalMatches: Number(data.value.totalMatches) || best.totalMatches,
            lastMatchNote: data.value.lastMatchNote,
            syncedEventIds: dbSynced || best.syncedEventIds || [],
            updatedAt: data.updated_at || new Date().toISOString(),
            source: "supabase",
          };
        }
      }
    }
  } catch (e) {
    // Table site_settings might not exist yet; gracefully keep baseline/memory
  }

  return best;
}

export async function saveLiveStats(update: {
  totalGoals: number;
  totalMatches?: number;
  lastMatchNote?: string;
  syncedEventIds?: string[];
  source?: LiveStatsRecord["source"];
}): Promise<LiveStatsRecord> {
  const now = new Date().toISOString();
  const existingSynced = memoryStats?.syncedEventIds || [];
  const mergedSynced = update.syncedEventIds
    ? Array.from(new Set([...existingSynced, ...update.syncedEventIds]))
    : existingSynced;

  const nextRecord: LiveStatsRecord = {
    totalGoals: update.totalGoals,
    totalMatches:
      update.totalMatches ||
      cr7CareerSummary.totalMatches + Math.max(0, update.totalGoals - cr7CareerSummary.totalGoals),
    lastMatchNote: update.lastMatchNote,
    syncedEventIds: mergedSynced,
    updatedAt: now,
    source: update.source || "supabase",
  };

  memoryStats = nextRecord;

  try {
    const supabase = getSupabaseServerClient();
    if (supabase) {
      await supabase.from("site_settings").upsert(
        {
          key: "cr7_live_stats",
          value: {
            totalGoals: nextRecord.totalGoals,
            totalMatches: nextRecord.totalMatches,
            lastMatchNote: nextRecord.lastMatchNote,
            syncedEventIds: nextRecord.syncedEventIds,
          },
          updated_at: now,
        },
        { onConflict: "key" }
      );
    }
  } catch (e) {
    // Graceful fallback to memory if site_settings table not created yet
  }

  return nextRecord;
}

/**
 * Builds model-specific thinkingConfig for Gemini 3.x / 4.x models.
 * - gemini-3.6-flash and *-lite (Gemini 3/4) support thinkingLevel: "minimal".
 * - gemini-3.8-flash, other Gemini 3/4 models, and gemini-flash-latest use "low" (3.8 rejects "minimal" with 400).
 * - Other models omit thinkingConfig.
 */
export function buildGeminiGenerationConfig(
  modelName: string,
  baseConfig: Record<string, any>,
  includeThinking = true
): Record<string, any> {
  if (!includeThinking) return { ...baseConfig };

  if (/^gemini-3\.6-flash/i.test(modelName) || (/^gemini-[34].*-lite/i.test(modelName))) {
    return {
      ...baseConfig,
      thinkingConfig: { thinkingLevel: "minimal" },
    };
  }
  if (/^gemini-[34]/i.test(modelName) || /^gemini-flash-latest/i.test(modelName)) {
    return {
      ...baseConfig,
      thinkingConfig: { thinkingLevel: "low" },
    };
  }
  return { ...baseConfig };
}

/**
 * Extracts only non-thought text parts from a Gemini v1beta candidate response.
 */
export function extractGeminiResponseText(resJson: any): string {
  const parts = resJson?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .filter((p: any) => !p?.thought && typeof p?.text === "string")
    .map((p: any) => p.text)
    .join("\n")
    .trim();
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  return fetch(url, {
    headers: { "User-Agent": "CR1000-Digital-Museum/2.2" },
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function parseGoogleNewsHeadlines(xml: string, limit = 5): string[] {
  const headlines: string[] = [];
  const itemRegex = /<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?(?:<pubDate>([\s\S]*?)<\/pubDate>)?[\s\S]*?<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null && headlines.length < limit) {
    const title = decodeHtmlEntities(match[1]);
    if (title) {
      const pubDateRaw = match[2] ? new Date(match[2].trim()) : null;
      const dateStr =
        pubDateRaw && !isNaN(pubDateRaw.getTime())
          ? pubDateRaw.toISOString().split("T")[0]
          : "";
      headlines.push(dateStr ? `[${dateStr}] ${title}` : title);
    }
  }
  return headlines;
}

interface ParsedEspnEvent {
  id: string;
  date: string;
  league: string;
  scoreline: string;
  completed: boolean;
}

function parseEspnScheduleEvents(data: any): ParsedEspnEvent[] {
  const events = Array.isArray(data?.events) ? data.events : [];
  return events
    .map((e: any) => {
      const comp = e?.competitions?.[0];
      const competitors = Array.isArray(comp?.competitors) ? comp.competitors : [];
      const home = competitors.find((c: any) => c.homeAway === "home") || competitors[0];
      const away = competitors.find((c: any) => c.homeAway === "away") || competitors[1];
      const homeName = home?.team?.shortDisplayName || home?.team?.displayName || "Home";
      const awayName = away?.team?.shortDisplayName || away?.team?.displayName || "Away";
      const homeScore = home?.score?.displayValue;
      const awayScore = away?.score?.displayValue;
      const completed =
        comp?.status?.type?.completed === true ||
        comp?.status?.type?.description === "Full Time";
      const scoreline =
        completed && homeScore !== undefined && awayScore !== undefined
          ? `${homeName} ${homeScore}-${awayScore} ${awayName}`
          : `${homeName} vs ${awayName}`;

      return {
        id: String(e?.id || ""),
        date: String(e?.date || ""),
        league: String(e?.league?.name || e?.season?.displayName || "Official Match"),
        scoreline,
        completed,
      };
    })
    .filter((e: ParsedEspnEvent) => Boolean(e.id && e.date));
}

/**
 * Queries ESPN Public Soccer API (Al Nassr ID 817 & Portugal ID 482) + Google News RSS
 * in parallel (~1-2s, zero Gemini quota usage) to detect official Ronaldo goals and
 * gather verified recent match context + upcoming fixtures.
 */
export async function detectLatestRonaldoGoals(
  currentGoals: number,
  maxBudgetMs = 8000,
  syncedEventIds: string[] = []
): Promise<{
  checked: boolean;
  updated: boolean;
  detectedGoals?: number;
  newlySyncedEventIds?: string[];
  matchSummary?: string;
  recentNewsContext?: string;
  suggestedTopic?: string;
  modelUsed?: string;
  reason?: string;
}> {
  const startedAt = Date.now();
  const fetchTimeoutMs = Math.min(5000, maxBudgetMs);
  const errors: string[] = [];

  const urls = {
    alNassrRecent: "https://site.api.espn.com/apis/site/v2/sports/soccer/all/teams/817/schedule",
    alNassrUpcoming: "https://site.api.espn.com/apis/site/v2/sports/soccer/all/teams/817/schedule?fixture=true",
    portugalRecent: "https://site.api.espn.com/apis/site/v2/sports/soccer/all/teams/482/schedule",
    googleNewsRss: "https://news.google.com/rss/search?q=Cristiano+Ronaldo+Al+Nassr+when:7d&hl=en-US&gl=US&ceid=US:en",
  };

  const [alNassrRes, alNassrUpcomingRes, portugalRes, rssRes] = await Promise.allSettled([
    fetchWithTimeout(urls.alNassrRecent, fetchTimeoutMs).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    }),
    fetchWithTimeout(urls.alNassrUpcoming, fetchTimeoutMs).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    }),
    fetchWithTimeout(urls.portugalRecent, fetchTimeoutMs).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    }),
    fetchWithTimeout(urls.googleNewsRss, fetchTimeoutMs).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    }),
  ]);

  const completedEvents: ParsedEspnEvent[] = [];
  if (alNassrRes.status === "fulfilled") {
    completedEvents.push(...parseEspnScheduleEvents(alNassrRes.value).filter((e) => e.completed));
  } else {
    errors.push(`ESPN Al Nassr recent: ${alNassrRes.reason?.message || "err"}`);
  }

  if (portugalRes.status === "fulfilled") {
    completedEvents.push(...parseEspnScheduleEvents(portugalRes.value).filter((e) => e.completed));
  } else {
    errors.push(`ESPN Portugal recent: ${portugalRes.reason?.message || "err"}`);
  }

  let upcomingEvents: ParsedEspnEvent[] = [];
  if (alNassrUpcomingRes.status === "fulfilled") {
    upcomingEvents = parseEspnScheduleEvents(alNassrUpcomingRes.value).slice(0, 2);
  } else {
    errors.push(`ESPN Al Nassr upcoming: ${alNassrUpcomingRes.reason?.message || "err"}`);
  }

  let headlines: string[] = [];
  if (rssRes.status === "fulfilled") {
    headlines = parseGoogleNewsHeadlines(rssRes.value, 5);
  } else {
    errors.push(`Google News RSS: ${rssRes.reason?.message || "err"}`);
  }

  if (
    alNassrRes.status === "rejected" &&
    alNassrUpcomingRes.status === "rejected" &&
    portugalRes.status === "rejected" &&
    rssRes.status === "rejected"
  ) {
    return {
      checked: false,
      updated: false,
      reason: errors.join(" | "),
    };
  }

  // Deduplicate completed events in the last 14 days (newest first)
  const nowMs = Date.now();
  const fourteenDaysAgoMs = nowMs - 14 * 86400 * 1000;
  const dedupCompleted = Array.from(
    new Map(
      completedEvents
        .filter((e) => {
          const t = new Date(e.date).getTime();
          return !isNaN(t) && t >= fourteenDaysAgoMs && t <= nowMs;
        })
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
        .map((e) => [e.id, e])
    ).values()
  ).slice(0, 4);

  // Fetch match summaries for up to 3 most recent matches in parallel to get exact Ronaldo goals
  const eventsToInspect = dedupCompleted.slice(0, 3);
  const summaryBudgetRemaining = Math.max(1500, maxBudgetMs - (Date.now() - startedAt));
  const summaryTimeout = Math.min(4000, summaryBudgetRemaining);

  const summaryResults = await Promise.allSettled(
    eventsToInspect.map((ev) =>
      fetchWithTimeout(
        `https://site.api.espn.com/apis/site/v2/sports/soccer/all/summary?event=${ev.id}`,
        summaryTimeout
      ).then((r) => (r.ok ? r.json() : null))
    )
  );

  const baselineCutoffMs = new Date(BASELINE_CUTOFF_ISO).getTime();
  let newGoalsToAdd = 0;
  const newlySyncedEventIds: string[] = [];
  const matchContextLines: string[] = [];
  let latestGoalSummary = "";

  eventsToInspect.forEach((ev, idx) => {
    const dateStr = ev.date.split("T")[0];
    const sumRes = summaryResults[idx];
    const summaryData = sumRes.status === "fulfilled" ? sumRes.value : null;

    const ronaldoGoalDetails: string[] = [];
    if (summaryData?.keyEvents && Array.isArray(summaryData.keyEvents)) {
      for (const ke of summaryData.keyEvents) {
        if (!ke?.scoringPlay) continue;
        const participantHit =
          Array.isArray(ke.participants) &&
          ke.participants.some((p: any) => /cristiano ronaldo/i.test(p?.athlete?.displayName || ""));
        const textHit = /cristiano ronaldo/i.test(ke.text || "");
        if (participantHit || textHit) {
          const minLabel = ke.clock?.displayValue || "";
          const isPen = ke.penaltyKick === true || /penalty/i.test(ke.text || "");
          ronaldoGoalDetails.push(`${minLabel}${isPen ? " pen" : ""}`.trim());
        }
      }
    }

    const ronaldoGoalsCount = ronaldoGoalDetails.length;
    const goalText =
      ronaldoGoalsCount > 0
        ? ` — Cristiano Ronaldo scored ${ronaldoGoalsCount} goal(s) (${ronaldoGoalDetails.join(", ")})`
        : " — Cristiano Ronaldo 0 goals";
    const line = `${dateStr} (${ev.league}): ${ev.scoreline}${goalText}`;
    matchContextLines.push(line);

    if (ronaldoGoalsCount > 0 && !latestGoalSummary) {
      latestGoalSummary = line;
    }

    const evTime = new Date(ev.date).getTime();
    if (
      evTime > baselineCutoffMs &&
      ronaldoGoalsCount > 0 &&
      !syncedEventIds.includes(ev.id)
    ) {
      newGoalsToAdd += ronaldoGoalsCount;
      newlySyncedEventIds.push(ev.id);
    }
  });

  const upcomingLines = upcomingEvents.map(
    (u) => `${u.date.split("T")[0]} (${u.league}): ${u.scoreline}`
  );

  const contextParts: string[] = [];
  if (matchContextLines.length > 0) {
    contextParts.push(`KẾT QUẢ THI ĐẤU GẦN ĐÂY (ESPN Official API):\n- ${matchContextLines.join("\n- ")}`);
  }
  if (upcomingLines.length > 0) {
    contextParts.push(`LỊCH THI ĐẤU SẮP TỚI:\n- ${upcomingLines.join("\n- ")}`);
  }
  if (headlines.length > 0) {
    contextParts.push(`TIN TỨC BÁO CHÍ QUỐC TẾ 7 NGÀY QUA:\n- ${headlines.join("\n- ")}`);
  }

  const recentNewsContext = contextParts.join("\n\n");
  const matchSummary =
    latestGoalSummary ||
    matchContextLines[0] ||
    headlines[0] ||
    "Đã đồng bộ dữ liệu trận đấu mới nhất từ ESPN & Google News";

  const suggestedTopic = matchContextLines[0]
    ? `Ký sự & giải mã chiến thuật từ trận gần nhất của CR7 (${matchContextLines[0]}) hướng tới mốc 1.000 bàn`
    : undefined;

  if (newGoalsToAdd > 0 && newGoalsToAdd <= 4) {
    return {
      checked: true,
      updated: true,
      detectedGoals: currentGoals + newGoalsToAdd,
      newlySyncedEventIds,
      matchSummary,
      recentNewsContext,
      suggestedTopic,
      modelUsed: "espn-official-api+google-news-rss",
    };
  }

  return {
    checked: true,
    updated: false,
    detectedGoals: currentGoals,
    newlySyncedEventIds: [],
    matchSummary,
    recentNewsContext,
    suggestedTopic,
    modelUsed: "espn-official-api+google-news-rss",
  };
}
