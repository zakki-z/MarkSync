import * as Y from 'yjs';

export type AgentMode = 'poll-synthesiser' | 'semantic-auditor';

export type PollSynthesisResult = {
  found: boolean;
  summary: string;
  question: string;
  options: string[];
};

export type AuditSeverity = 'high' | 'medium' | 'low';

export type AuditFinding = {
  severity: AuditSeverity;
  category: string;
  excerpt: string;
  warning: string;
  suggestion: string;
};

export type SemanticAuditResult = {
  summary: string;
  findings: AuditFinding[];
};

export const POLL_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    found: {
      type: 'BOOLEAN',
      description:
        'True if the document contains a debate, open question, or alternatives suitable for a poll.',
    },
    summary: {
      type: 'STRING',
      description: 'Short explanation of what was detected or why no poll was generated.',
    },
    question: {
      type: 'STRING',
      description: 'Concise single-line poll question without double quotes.',
    },
    options: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description: 'Between 2 and 6 concise, distinct voting options.',
    },
  },
  required: ['found', 'summary', 'question', 'options'],
} as const;

export const AUDIT_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: {
      type: 'STRING',
      description: 'One-sentence overall security and compliance summary of the document.',
    },
    findings: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          severity: {
            type: 'STRING',
            enum: ['high', 'medium', 'low'],
          },
          category: {
            type: 'STRING',
            description: 'Short category such as Secrets/PII, Inclusivity, or ADR Completeness.',
          },
          excerpt: {
            type: 'STRING',
            description:
              'Brief redacted reference to the risky phrase (never echo full credentials or keys).',
          },
          warning: {
            type: 'STRING',
            description: 'Concise explanation of the policy or security risk.',
          },
          suggestion: {
            type: 'STRING',
            description: 'Concrete remediation step.',
          },
        },
        required: ['severity', 'category', 'excerpt', 'warning', 'suggestion'],
      },
    },
  },
  required: ['summary', 'findings'],
} as const;

export function isAgentMode(value: unknown): value is AgentMode {
  return value === 'poll-synthesiser' || value === 'semantic-auditor';
}

export function buildAgentPrompt(
  mode: AgentMode,
  title: string,
  markdown: string,
): { systemPrompt: string; userPrompt: string } {
  const safeTitle = title.trim() || 'Untitled document';
  if (mode === 'poll-synthesiser') {
    return {
      systemPrompt: [
        'You are the MarkSync Unstructured-to-DSL Synthesiser.',
        'Read the Markdown document (such as meeting notes or a design discussion) and identify the main unresolved debate or decision.',
        'If there is a genuine decision or debate with at least two choices, set found=true and produce one crisp poll question with 2 to 6 distinct options.',
        'If the document has no open decision or choices to vote on, set found=false, question="", options=[].',
        'Never include Markdown fences, colons (:::), or double quotes in the question or options.',
      ].join(' '),
      userPrompt: `Document title: ${safeTitle}\n\nMarkdown content:\n${markdown}`,
    };
  }

  return {
    systemPrompt: [
      'You are the MarkSync Semantic Auditor for engineering and security compliance.',
      'Review the Markdown document semantically (not just naive keyword matching) for:',
      '(1) Accidental secrets, API keys, passwords, private tokens, or sensitive PII (emails, phone numbers, home addresses).',
      '(2) Non-inclusive legacy engineering terms (e.g. master/slave, whitelist/blacklist, sanity check).',
      '(3) Architectural Decision Records (ADRs) missing required sections such as Context, Decision, or Consequences.',
      'Never echo full secret values in excerpts—redact them (e.g. "AKIA...REDACTED").',
      'Return findings=[] if the document is clean. Ignore existing AI Semantic Audit callouts.',
    ].join(' '),
    userPrompt: `Document title: ${safeTitle}\n\nMarkdown content:\n${markdown}`,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeLine(value: string, maxLength: number): string {
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function sanitizePollText(value: string, maxLength: number): string {
  return sanitizeLine(value.replace(/"/g, "'").replace(/:{3,}/g, ''), maxLength);
}

/** Programmatically validates structured poll JSON from the LLM before it can touch document state. */
export function validatePollPayload(raw: unknown): PollSynthesisResult {
  if (!isRecord(raw)) {
    throw new Error('LLM returned a non-object payload for poll synthesis.');
  }
  if (typeof raw.found !== 'boolean') {
    throw new Error('Poll payload is missing a boolean "found" field.');
  }
  const summary =
    typeof raw.summary === 'string' && sanitizeLine(raw.summary, 240)
      ? sanitizeLine(raw.summary, 240)
      : raw.found
        ? 'Synthesised a live poll from the document.'
        : 'No unresolved debate or voting choices were detected in this document.';

  if (!raw.found) {
    return { found: false, summary, question: '', options: [] };
  }

  if (typeof raw.question !== 'string') {
    throw new Error('Poll payload is missing a valid "question" string.');
  }
  const question = sanitizePollText(raw.question, 160);
  if (!question) {
    throw new Error('Poll question is empty after sanitisation.');
  }

  if (!Array.isArray(raw.options)) {
    throw new Error('Poll payload is missing an "options" array.');
  }

  const seen = new Set<string>();
  const options: string[] = [];
  for (const item of raw.options) {
    if (typeof item !== 'string') continue;
    const cleaned = sanitizePollText(item, 100);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push(cleaned);
    if (options.length >= 6) break;
  }

  if (options.length < 2) {
    throw new Error('Poll payload must contain at least 2 distinct valid options.');
  }

  return { found: true, summary, question, options };
}

const VALID_SEVERITIES = new Set<AuditSeverity>(['high', 'medium', 'low']);

/** Programmatically validates structured semantic audit JSON from the LLM. */
export function validateAuditPayload(raw: unknown): SemanticAuditResult {
  if (!isRecord(raw)) {
    throw new Error('LLM returned a non-object payload for semantic audit.');
  }
  if (typeof raw.summary !== 'string' || !sanitizeLine(raw.summary, 280)) {
    throw new Error('Semantic audit payload is missing a valid "summary" string.');
  }
  if (!Array.isArray(raw.findings)) {
    throw new Error('Semantic audit payload is missing a "findings" array.');
  }

  const findings: AuditFinding[] = [];
  for (const entry of raw.findings) {
    if (!isRecord(entry)) {
      throw new Error('Semantic audit finding must be an object.');
    }
    const rawSeverity = typeof entry.severity === 'string' ? entry.severity.toLowerCase() : '';
    if (!VALID_SEVERITIES.has(rawSeverity as AuditSeverity)) {
      throw new Error(`Invalid audit severity: "${String(entry.severity)}".`);
    }
    if (typeof entry.category !== 'string' || typeof entry.warning !== 'string') {
      throw new Error('Semantic audit finding is missing category or warning.');
    }
    const category = sanitizeLine(entry.category, 60);
    const warning = sanitizeLine(entry.warning, 240);
    const excerpt = typeof entry.excerpt === 'string' ? sanitizeLine(entry.excerpt, 80) : '';
    const suggestion =
      typeof entry.suggestion === 'string' && sanitizeLine(entry.suggestion, 200)
        ? sanitizeLine(entry.suggestion, 200)
        : 'Review and remediate this item.';

    if (!category || !warning) {
      throw new Error('Semantic audit finding has empty category or warning.');
    }

    findings.push({
      severity: rawSeverity as AuditSeverity,
      category,
      excerpt,
      warning,
      suggestion,
    });
    if (findings.length >= 10) break;
  }

  return {
    summary: sanitizeLine(raw.summary, 280),
    findings,
  };
}

/** Formats a validated poll payload into exact MarkSync Task 4 poll DSL syntax. */
export function formatPollBlock(result: PollSynthesisResult): string | null {
  if (!result.found || !result.question || result.options.length < 2) return null;
  return [
    `:::poll "${result.question}"`,
    ...result.options.map((option) => `- ${option}`),
    ':::',
  ].join('\n');
}

/** Formats validated semantic audit findings into safe Markdown warning callouts. */
export function formatAuditCallouts(result: SemanticAuditResult): string | null {
  if (result.findings.length === 0) return null;
  const lines = [
    `> **[AI Semantic Audit]** ${result.summary}`,
    ...result.findings.map((finding) => {
      const level = finding.severity.toUpperCase();
      const excerptPart = finding.excerpt ? ` (\`${finding.excerpt.replace(/`/g, "'")}\`)` : '';
      return `> - **[${level} · ${finding.category}]**${excerptPart}: ${finding.warning} *Fix: ${finding.suggestion}*`;
    }),
  ];
  return lines.join('\n');
}

export function injectAgentMarkdown(doc: Y.Doc, ytext: Y.Text, markdownBlock: string): boolean {
  const trimmed = markdownBlock.trim();
  if (!trimmed) return false;
  doc.transact(() => {
    const current = ytext.toString();
    const prefix =
      current.trim().length === 0
        ? ''
        : current.endsWith('\n\n')
          ? ''
          : current.endsWith('\n')
            ? '\n'
            : '\n\n';
    ytext.insert(ytext.length, `${prefix}${trimmed}\n`);
  });
  return true;
}
