import {
  isConcreteDomainProfile,
  type AssumptionsRegimeEntry,
  type ConcreteDomainProfile,
  type InferredProfileRecommendation,
} from "./contract.ts";

interface GenericContentPart {
  type?: unknown;
  text?: unknown;
  name?: unknown;
  arguments?: unknown;
  id?: unknown;
}

interface GenericMessage {
  id?: unknown;
  role?: unknown;
  content?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  isError?: unknown;
}

const RECOMMENDATION_RE =
  /Domain\s+Pedagogy\s+Recommendation\s*:\s*primaryProfile\s*=\s*([a-z-]+)(?:\s*,\s*secondaryProfile\s*=\s*([a-z-]+))?/i;

const ASSUMPTIONS_HEADING_RE =
  /^(?:#{1,4}\s+|(?:\*\*|__))\s*(?:Model\s+)?Assumptions\s*(?:&|and)\s*(?:Regime(?:\s+Box)?|Scope)\b[^\n]*/i;

const NEXT_HEADING_RE = /^(?:#{1,4}\s+|---\s*$|\*\*\*\s*$)/;

function parseRecommendationFromText(text: string): InferredProfileRecommendation | null {
  const match = RECOMMENDATION_RE.exec(text);
  if (!match) return null;
  const rawPrimary = match[1]?.toLowerCase();
  if (!isConcreteDomainProfile(rawPrimary)) return null;
  const rawSecondary = match[2]?.toLowerCase();
  const secondaryProfile: ConcreteDomainProfile | undefined =
    rawSecondary && rawSecondary !== "none" && isConcreteDomainProfile(rawSecondary) && rawSecondary !== rawPrimary
      ? rawSecondary
      : undefined;

  const afterMatch = text.slice(match.index + match[0].length).trim();
  const firstLine = afterMatch.split(/\r?\n/)[0]?.replace(/^[-–—:\s]+/, "").trim();
  const rationale = firstLine && firstLine.length > 0 ? firstLine.slice(0, 240) : undefined;

  return {
    primaryProfile: rawPrimary,
    ...(secondaryProfile !== undefined ? { secondaryProfile } : {}),
    ...(rationale !== undefined ? { rationale } : {}),
  };
}

/** Extract the latest Prober Domain Pedagogy Recommendation from concluded probe_done calls. */
export function extractProbeRecommendation(
  messages: readonly unknown[] | undefined,
): InferredProfileRecommendation | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;

  const failedToolCallIds = new Set<string>();
  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const msg = raw as GenericMessage;
    if (msg.role === "toolResult" && msg.isError === true && typeof msg.toolCallId === "string") {
      failedToolCallIds.add(msg.toolCallId);
    }
  }

  let found: InferredProfileRecommendation | null = null;
  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const msg = raw as GenericMessage;
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const part of msg.content as GenericContentPart[]) {
      if (!part || typeof part !== "object") continue;
      if (part.type !== "toolCall" || part.name !== "probe_done") continue;
      if (typeof part.id === "string" && failedToolCallIds.has(part.id)) continue;
      const args = part.arguments;
      if (!args || typeof args !== "object") continue;
      const assessment = (args as Record<string, unknown>).assessment;
      if (!assessment || typeof assessment !== "object") continue;
      const summary = (assessment as Record<string, unknown>).summary;
      if (typeof summary === "string") {
        const parsed = parseRecommendationFromText(summary);
        if (parsed) found = parsed;
      }
      if (!found && Array.isArray((assessment as Record<string, unknown>).strands)) {
        for (const strand of (assessment as { strands: unknown[] }).strands) {
          if (strand && typeof strand === "object" && typeof (strand as Record<string, unknown>).assessment === "string") {
            const parsed = parseRecommendationFromText((strand as { assessment: string }).assessment);
            if (parsed) {
              found = parsed;
              break;
            }
          }
        }
      }
    }
  }
  return found;
}

function extractBoxesFromMarkdown(markdown: string, messageId?: string): AssumptionsRegimeEntry[] {
  const lines = markdown.split(/\r?\n/);
  const entries: AssumptionsRegimeEntry[] = [];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim().replace(/^>\s*/, "");
    if (!ASSUMPTIONS_HEADING_RE.test(trimmed)) {
      i++;
      continue;
    }

    const title = trimmed
      .replace(/^#{1,4}\s+/, "")
      .replace(/^\*\*(.+?)\*\*:?$/, "$1")
      .replace(/^__(.+?)__:?$/, "$1")
      .replace(/:$/, "")
      .trim();

    const bodyLines: string[] = [];
    i++;
    while (i < lines.length) {
      const nextRaw = lines[i] ?? "";
      const nextTrimmed = nextRaw.trim();
      const unquoted = nextTrimmed.replace(/^>\s*/, "");
      if (bodyLines.length > 0 && NEXT_HEADING_RE.test(unquoted)) break;
      if (bodyLines.length > 0 && ASSUMPTIONS_HEADING_RE.test(unquoted)) break;
      bodyLines.push(nextRaw.replace(/^>\s?/, ""));
      i++;
    }

    const body = bodyLines.join("\n").trim();
    if (body.length > 0) {
      entries.push({
        title: title || "Assumptions & Regime Box",
        markdown: body,
        ...(messageId ? { messageId } : {}),
      });
    }
  }
  return entries;
}

/** Extract recent Assumptions & Regime Box blocks from native session messages (newest first). */
export function extractAssumptionsRegimeBoxes(
  messages: readonly unknown[] | undefined,
  maxEntries = 5,
): AssumptionsRegimeEntry[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const collected: AssumptionsRegimeEntry[] = [];
  const seen = new Set<string>();

  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const msg = raw as GenericMessage;
    if (msg.role !== "assistant") continue;
    const messageId = typeof msg.id === "string" ? msg.id : undefined;

    const textChunks: string[] = [];
    if (typeof msg.content === "string") {
      textChunks.push(msg.content);
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content as GenericContentPart[]) {
        if (part && typeof part === "object" && part.type === "text" && typeof part.text === "string") {
          textChunks.push(part.text);
        }
      }
    }

    for (const chunk of textChunks) {
      for (const entry of extractBoxesFromMarkdown(chunk, messageId)) {
        const key = `${entry.title}\n${entry.markdown}`;
        if (seen.has(key)) continue;
        seen.add(key);
        collected.push(entry);
      }
    }
  }

  return collected.reverse().slice(0, maxEntries);
}
