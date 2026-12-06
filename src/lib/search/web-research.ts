import "server-only";
import {
  googleCustomSearch,
  isGoogleWebSearchConfigured,
  type GoogleSearchHit,
} from "@/lib/search/google-custom-search";
import {
  fetchRedditResearch,
  formatRedditResearchContext,
} from "@/lib/search/reddit-research";

export const WEB_RESEARCH_INSTRUCTIONS = `Omera runs web research on the server before this reply.
When a "Google web search" section appears below, you MUST treat it as live web research already done for the user.
Use those snippets and URLs for facts. Cite sources as markdown links.
When hits are present, the reply must include at least one of those markdown links and must not answer a current-facts question from memory alone.
When a "Reddit community research" section appears below, treat it as cached public opinion, not verified fact. Say it is a Reddit snapshot if you use it. Cite the linked thread as a markdown link.
NEVER say you cannot browse the web, lack real-time access, or are "only trained on data" when this section is present.
If results are empty or marked failed, answer from what you know about the topic, state that live search returned no usable hits, and do not lecture the user about AI training limits.`;

export function shouldResearchOnGoogle(userMessage: string): boolean {
  const text = userMessage.trim();
  if (text.length < 4) return false;
  if (
    /^(hi|hello|hey|thanks|thank you|ok|okay|cool|great)\b[!.,?\s]*$/i.test(
      text,
    )
  ) {
    return false;
  }
  if (
    /\b(google|search the web|search online|look up|look online|find out about|browse the web|on the internet)\b/i.test(
      text,
    )
  ) {
    return true;
  }
  return text.length >= 6;
}

const CURRENT_FACT =
  /\b(current|currently|latest|today|tonight|yesterday|this week|this month|this year|20[12]\d|fee|fees|price|prices|tariff|rate|rates|deadline|gazette|minister|sars|cipc|exchange rate|inflation|tender notice|who is|announced|right now|as of|news|weather|forecast|score|election|rand|dollar)\b/i;

/** True when the answer depends on facts that go stale (fees, dates, office-holders, prices). */
export function questionNeedsCurrentFacts(userMessage: string): boolean {
  const text = userMessage.trim();
  if (text.length < 8) return false;
  if (
    /\b(google|search the web|search online|look up|look online|find out about|browse the web|on the internet)\b/i.test(
      text,
    )
  ) {
    return true;
  }
  return CURRENT_FACT.test(text);
}

export const GOOGLE_SEARCH_ENV_NOTE =
  "Google web search is not configured on the server. Set GOOGLE_SEARCH_API_KEY and GOOGLE_SEARCH_ENGINE_ID (GOOGLE_CSE_ID is also accepted).";

const QUERY_PREFIX =
  /^(?:please\s+)?(?:(?:can|could)\s+you\s+)?(?:(?:the\s+)?ai\s+)?(?:must\s+)?(?:google|search(?:\s+the\s+web|\s+online)?|look\s+up)\s+(?:for\s+)?/i;

export function buildGoogleSearchQuery(userMessage: string): string {
  let q = userMessage.trim().split(/\n/)[0]?.trim() ?? "";
  q = q.replace(QUERY_PREFIX, "");
  q = q.replace(/\b(?:please|thanks|thank you)\.?$/i, "").trim();
  q = q.replace(/\s+/g, " ").slice(0, 256);
  if (q.length >= 3) return q;

  const brand = userMessage.match(
    /\b(vilatech|vilakazi|omera|cipc|sars)\b/i,
  )?.[0];
  return brand ?? userMessage.trim().slice(0, 120);
}

export function formatWebResearchContext(
  query: string,
  hits: GoogleSearchHit[],
  queriedAtIso: string,
  status: "ok" | "empty" | "failed" = hits.length ? "ok" : "empty",
): string {
  const safeQuery = query.replace(/"/g, "'");
  if (status === "failed") {
    return `${WEB_RESEARCH_INSTRUCTIONS}

## Google web search
Query: "${safeQuery}" (attempted ${queriedAtIso})
Status: search request failed (configuration, quota, or timeout).
Tell the user Omera attempted Google research but could not fetch results this time. Answer from general knowledge about the topic without claiming you cannot ever search the web.`;
  }
  if (hits.length === 0) {
    return `${WEB_RESEARCH_INSTRUCTIONS}

## Google web search
Query: "${safeQuery}" (retrieved ${queriedAtIso})
Status: no results returned for this query.
Summarize what you know about the topic (e.g. VILATECH as the company behind Omera) and suggest the user check official sites. Do not claim you lack internet access.`;
  }
  const lines = hits.map(
    (hit, index) =>
      `${index + 1}. **${hit.title}**\n   ${hit.snippet}\n   URL: ${hit.link}`,
  );
  return `${WEB_RESEARCH_INSTRUCTIONS}

## Google web search
Query: "${safeQuery}" (retrieved ${queriedAtIso})

${lines.join("\n\n")}`;
}

async function runSearchWithFallbacks(
  userMessage: string,
  signal?: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ query: string; hits: GoogleSearchHit[]; status: "ok" | "empty" | "failed" }> {
  const primary = buildGoogleSearchQuery(userMessage);
  const queries = [primary];
  const brand = userMessage.match(/\b(vilatech|vilakazi)\b/i)?.[0];
  if (brand) {
    if (primary.toLowerCase() !== brand.toLowerCase()) {
      queries.push(brand);
    }
    queries.push(`${brand} South Africa`);
  }
  const keywords = userMessage
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(
      (word) =>
        word.length >= 4 &&
        !/^(what|when|where|which|this|that|with|from|about|please|could|would|there|their|have|your|does|will|need|into)$/.test(
          word,
        ),
    )
    .slice(0, 8)
    .join(" ");
  if (keywords.length >= 8 && keywords.toLowerCase() !== primary.toLowerCase()) {
    queries.push(keywords);
  }

  let lastError = false;
  const seen = new Set<string>();
  for (const query of queries) {
    const key = query.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const hits = await googleCustomSearch(query, signal, env);
      if (hits.length > 0) {
        return { query, hits, status: "ok" };
      }
    } catch {
      lastError = true;
    }
  }
  return {
    query: primary,
    hits: [],
    status: lastError ? "failed" : "empty",
  };
}

export async function buildWebResearchSystemContext(
  userMessage: string,
  signal?: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  // Bounded research only runs when the current-facts heuristic matches,
  // so plain questions stream immediately instead of waiting on search.
  if (!questionNeedsCurrentFacts(userMessage)) {
    return null;
  }

  const queriedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const [search, reddit] = await Promise.all([
    isGoogleWebSearchConfigured(env)
      ? runSearchWithFallbacks(userMessage, signal, env)
      : Promise.resolve(null),
    fetchRedditResearch(userMessage, signal, env),
  ]);
  const googleBlock = search
    ? formatWebResearchContext(search.query, search.hits, queriedAt, search.status)
    : `${WEB_RESEARCH_INSTRUCTIONS}

## Google web search
Status: not configured.
${GOOGLE_SEARCH_ENV_NOTE}
Do not invent Google hits. Use a Reddit snapshot below when one is present, and say when live Google results were unavailable.`;
  const redditBlock = formatRedditResearchContext(reddit, queriedAt);
  return redditBlock ? `${googleBlock}\n\n${redditBlock}` : googleBlock;
}

function researchWaitMs(env: NodeJS.ProcessEnv): number {
  const raw = env.GOOGLE_SEARCH_MAX_WAIT_MS?.trim();
  const parsed = raw ? Number.parseInt(raw, 10) : 18000;
  if (!Number.isFinite(parsed) || parsed < 2000) return 18000;
  return Math.min(30000, parsed);
}

/** Caps Google latency so chat still streams if search is slow (demo-friendly). */
export async function buildWebResearchSystemContextBounded(
  userMessage: string,
  requestSignal?: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  if (!questionNeedsCurrentFacts(userMessage)) {
    return null;
  }

  const budgetMs = researchWaitMs(env);
  const controller = new AbortController();
  const abort = () => controller.abort();
  requestSignal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, budgetMs);
  try {
    return await buildWebResearchSystemContext(
      userMessage,
      controller.signal,
      env,
    );
  } catch {
    const queriedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    return formatWebResearchContext(
      buildGoogleSearchQuery(userMessage),
      [],
      queriedAt,
      "failed",
    );
  } finally {
    clearTimeout(timer);
    requestSignal?.removeEventListener("abort", abort);
  }
}
