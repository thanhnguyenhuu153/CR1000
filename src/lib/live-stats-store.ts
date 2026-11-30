import { getSupabaseServerClient } from "./supabase";
import { cr7CareerSummary } from "@/data/cr7-stats";

export interface LiveStatsRecord {
  totalGoals: number;
  totalMatches: number;
  lastMatchNote?: string;
  updatedAt: string;
  source: "default" | "memory" | "supabase" | "auto_sync";
}

let memoryStats: LiveStatsRecord | null = null;

export async function getLiveStats(): Promise<LiveStatsRecord> {
  const baseline: LiveStatsRecord = {
    totalGoals: cr7CareerSummary.totalGoals,
    totalMatches: cr7CareerSummary.totalMatches,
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
        if (dbGoals >= best.totalGoals) {
          best = {
            totalGoals: dbGoals,
            totalMatches: Number(data.value.totalMatches) || best.totalMatches,
            lastMatchNote: data.value.lastMatchNote,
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
  source?: LiveStatsRecord["source"];
}): Promise<LiveStatsRecord> {
  const now = new Date().toISOString();
  const nextRecord: LiveStatsRecord = {
    totalGoals: update.totalGoals,
    totalMatches:
      update.totalMatches ||
      cr7CareerSummary.totalMatches + Math.max(0, update.totalGoals - cr7CareerSummary.totalGoals),
    lastMatchNote: update.lastMatchNote,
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
 * Legacy Gemini 2.0 models reject thinkingConfig with HTTP 400.
 */
export function buildGeminiGenerationConfig(
  modelName: string,
  baseConfig: Record<string, any>,
  includeThinking = true
): Record<string, any> {
  if (!includeThinking) return { ...baseConfig };

  if (/^gemini-[34].*flash/i.test(modelName)) {
    return {
      ...baseConfig,
      thinkingConfig: { thinkingLevel: "minimal" },
    };
  }
  if (/^gemini-[34]/i.test(modelName)) {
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

/**
 * Queries Gemini with Google Search Grounding to check Cristiano Ronaldo's
 * latest official matches & goals over the last 7 days plus upcoming fixtures.
 */
export async function detectLatestRonaldoGoals(
  currentGoals: number,
  maxBudgetMs = 14000
): Promise<{
  checked: boolean;
  updated: boolean;
  detectedGoals?: number;
  matchSummary?: string;
  recentNewsContext?: string;
  suggestedTopic?: string;
  modelUsed?: string;
  reason?: string;
}> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return { checked: false, updated: false, reason: "Missing GEMINI_API_KEY" };
  }

  const todayIso = new Date().toISOString().split("T")[0];
  const prompt = `Today is ${todayIso}. Use Google Search to find verified football results, goals, and news for Cristiano Ronaldo (Al Nassr and Portugal) over the last 7 days, plus his next upcoming scheduled fixture.
Our database currently records his official senior career goal total as ${currentGoals}.
Return ONLY valid JSON (no markdown fences) matching this exact schema:
{
  "scoredRecently": true | false,
  "goalsScoredSinceRecorded": 0,
  "newOfficialTotal": ${currentGoals},
  "matchSummary": "Concise factual summary of his most recent match(es), scorelines, dates, and goals",
  "recentNewsContext": "2-4 sentences in English summarizing CR7 matches/goals in the past 7 days, key moments, and his next upcoming fixture",
  "suggestedTopic": "A compelling Vietnamese sports journalism headline/topic based on the latest real event"
}`;

  const groundingModels = Array.from(
    new Set([
      process.env.GEMINI_MODEL || "gemini-3.8-flash",
      "gemini-3.8-flash",
      "gemini-2.0-flash",
    ])
  ).slice(0, 2);

  const startedAt = Date.now();
  const errors: string[] = [];

  for (const modelName of groundingModels) {
    const remainingMs = maxBudgetMs - (Date.now() - startedAt);
    if (remainingMs < 2500) {
      errors.push(`[${modelName}]: Out of grounding budget (${maxBudgetMs}ms)`);
      break;
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;

    for (const allowThinking of [true, false]) {
      const attemptRemainingMs = maxBudgetMs - (Date.now() - startedAt);
      if (attemptRemainingMs < 2000) break;

      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            tools: [{ googleSearch: {} }],
            generationConfig: buildGeminiGenerationConfig(
              modelName,
              { temperature: 0.1 },
              allowThinking
            ),
          }),
          signal: AbortSignal.timeout(Math.min(10000, attemptRemainingMs)),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          let shortMsg = errText.slice(0, 140);
          try {
            shortMsg = JSON.parse(errText)?.error?.message || shortMsg;
          } catch {}

          if (res.status === 400 && allowThinking && /thinking/i.test(shortMsg)) {
            continue; // Retry once without thinkingConfig
          }
          errors.push(`[${modelName} (${res.status})]: ${shortMsg}`);
          break;
        }

        const json = await res.json();
        const rawText = extractGeminiResponseText(json);
        const cleaned = rawText
          .replace(/^```json\s*/i, "")
          .replace(/^```\s*/i, "")
          .replace(/\s*```$/i, "");

        const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
          errors.push(`[${modelName}]: Non-JSON grounding output`);
          break;
        }

        const parsed = JSON.parse(jsonMatch[0]);
        const candidateTotal = Number(parsed.newOfficialTotal);

        // Strict anti-hallucination guard: only accept +1 to +4 goals above current stored total
        if (
          parsed.scoredRecently === true &&
          Number.isInteger(candidateTotal) &&
          candidateTotal > currentGoals &&
          candidateTotal <= currentGoals + 4
        ) {
          return {
            checked: true,
            updated: true,
            detectedGoals: candidateTotal,
            matchSummary: parsed.matchSummary || `Ronaldo scored to reach ${candidateTotal} goals`,
            recentNewsContext: parsed.recentNewsContext || parsed.matchSummary,
            suggestedTopic: parsed.suggestedTopic,
            modelUsed: modelName,
          };
        }

        return {
          checked: true,
          updated: false,
          detectedGoals: currentGoals,
          matchSummary: parsed.matchSummary || "No new official goals beyond recorded total in last 7 days",
          recentNewsContext: parsed.recentNewsContext || parsed.matchSummary,
          suggestedTopic: parsed.suggestedTopic,
          modelUsed: modelName,
        };
      } catch (e: any) {
        errors.push(`[${modelName} (err)]: ${e?.message || "Unknown error"}`);
        break;
      }
    }
  }

  return {
    checked: false,
    updated: false,
    reason: errors.length > 0 ? errors.join(" | ") : "Search grounding unavailable",
  };
}
