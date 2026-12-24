import type { RuleId } from './types.js';

export interface IgnoreIndex {
  ignoredAllLines: Set<number>;
  ignoredRulesByLine: Map<number, Set<string>>;
}

const IGNORE_PATTERN = /(?:--|\/\/|#)\s*schemapilot-ignore(?:\s+([A-Z0-9_,\s-]+))?/i;

export function buildIgnoreIndex(content: string): IgnoreIndex {
  const lines = content.split(/\r?\n/);
  const ignoredAllLines = new Set<number>();
  const ignoredRulesByLine = new Map<number, Set<string>>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const match = IGNORE_PATTERN.exec(line);
    if (!match) continue;

    const lineNum = i + 1;
    const rawRules = (match[1] ?? '').trim();
    const trimmedBeforeComment = line
      .slice(0, match.index)
      .trim();

    // If the comment is on its own line, it applies to the next non-empty line (lineNum + 1).
    // If it trails code on the same line, it applies to lineNum.
    let targetLine = lineNum;
    if (trimmedBeforeComment.length === 0) {
      let nextIdx = i + 1;
      while (nextIdx < lines.length && (lines[nextIdx] ?? '').trim().length === 0) {
        nextIdx++;
      }
      targetLine = nextIdx + 1;
    }

    if (!rawRules) {
      ignoredAllLines.add(targetLine);
    } else {
      const ruleSet = ignoredRulesByLine.get(targetLine) ?? new Set<string>();
      for (const part of rawRules.split(/[\s,]+/)) {
        const cleaned = part.trim().toUpperCase();
        if (cleaned.length > 0) {
          ruleSet.add(cleaned);
        }
      }
      ignoredRulesByLine.set(targetLine, ruleSet);
    }
  }

  return { ignoredAllLines, ignoredRulesByLine };
}

export function isLineIgnored(
  index: IgnoreIndex,
  line: number,
  ruleId: RuleId | string,
): boolean {
  if (index.ignoredAllLines.has(line)) return true;
  const rules = index.ignoredRulesByLine.get(line);
  if (!rules) return false;
  return rules.has(ruleId.toUpperCase());
}
