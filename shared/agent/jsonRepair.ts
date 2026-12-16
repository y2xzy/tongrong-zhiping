/**
 * Attempts to extract and parse a valid JSON object from messy LLM or reasoning-model outputs.
 */
function stripTrailingCommas(jsonText: string): string {
  return jsonText.replace(/,\s*([}\]])/g, '$1');
}

function escapeLiteralNewlinesInStrings(jsonText: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < jsonText.length; i += 1) {
    const ch = jsonText[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      out += ch;
      inString = !inString;
      continue;
    }
    if (inString && (ch === '\n' || ch === '\r')) {
      out += ch === '\n' ? '\\n' : '';
      continue;
    }
    out += ch;
  }
  return out;
}

function tryParseObject<T>(candidate: string): T | null {
  const attempts = [
    candidate,
    stripTrailingCommas(candidate),
    stripTrailingCommas(escapeLiteralNewlinesInStrings(candidate))
  ];
  for (const text of attempts) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as T;
      }
    } catch {
      // Try next cleanup pass
    }
  }
  return null;
}

function extractBalancedJsonObjects(text: string): string[] {
  const results: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        results.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return results;
}

export function repairAndParseJson<T = Record<string, unknown>>(rawText: string): T | null {
  if (!rawText || typeof rawText !== 'string') return null;

  const trimmed = rawText.trim();

  // 1. Prefer fenced code blocks (try from last to first in case earlier reasoning had pseudo-code)
  const fences = Array.from(trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi));
  for (let i = fences.length - 1; i >= 0; i -= 1) {
    const body = fences[i]?.[1]?.trim();
    if (body) {
      const parsed = tryParseObject<T>(body);
      if (parsed) return parsed;
    }
  }

  // 2. Scan balanced `{ ... }` blocks from last to first
  const candidates = extractBalancedJsonObjects(trimmed);
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const parsed = tryParseObject<T>(candidates[i]);
    if (parsed) return parsed;
  }

  // 3. Last resort outermost slice
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return tryParseObject<T>(trimmed.slice(firstBrace, lastBrace + 1));
  }

  return null;
}
