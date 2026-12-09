import { NextResponse } from 'next/server';
import {
  AUDIT_RESPONSE_SCHEMA,
  buildAgentPrompt,
  formatAuditCallouts,
  formatPollBlock,
  isAgentMode,
  POLL_RESPONSE_SCHEMA,
  validateAuditPayload,
  validatePollPayload,
} from '@/src/ai/agent';
import { forbidden, mutationAllowed, sessionToken, unauthorized } from '@/src/server/session';

const MAX_MARKDOWN_LENGTH = 50_000;
const GEMINI_TIMEOUT_MS = 25_000;

type GeminiApiResponse = {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { message?: string };
};

export async function POST(request: Request): Promise<Response> {
  if (!mutationAllowed(request)) return forbidden();
  if (!sessionToken(request)) return unauthorized();

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return NextResponse.json(
      { detail: 'AI Agent is not configured on this server (missing GEMINI_API_KEY).' },
      { status: 503 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ detail: 'Invalid JSON request body.' }, { status: 400 });
  }

  const payload = body as { mode?: unknown; markdown?: unknown; title?: unknown };
  if (!isAgentMode(payload.mode)) {
    return NextResponse.json(
      { detail: 'Unsupported agent mode. Use "poll-synthesiser" or "semantic-auditor".' },
      { status: 400 },
    );
  }
  if (typeof payload.markdown !== 'string' || !payload.markdown.trim()) {
    return NextResponse.json(
      { detail: 'Document content cannot be empty when invoking the AI Agent.' },
      { status: 400 },
    );
  }
  if (payload.markdown.length > MAX_MARKDOWN_LENGTH) {
    return NextResponse.json(
      {
        detail: `Document exceeds the ${MAX_MARKDOWN_LENGTH.toLocaleString()} character AI limit.`,
      },
      { status: 413 },
    );
  }

  const title = typeof payload.title === 'string' ? payload.title : '';
  const model = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
  const { systemPrompt, userPrompt } = buildAgentPrompt(payload.mode, title, payload.markdown);
  const responseSchema =
    payload.mode === 'poll-synthesiser' ? POLL_RESPONSE_SCHEMA : AUDIT_RESPONSE_SCHEMA;

  let upstream: Response;
  try {
    upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
            responseSchema,
          },
        }),
        signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      },
    );
  } catch (err: unknown) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    return NextResponse.json(
      { detail: timedOut ? 'AI Agent request timed out.' : 'Unable to reach the Gemini API.' },
      { status: 504 },
    );
  }

  const rawResult = (await upstream.json().catch(() => null)) as GeminiApiResponse | null;
  if (!upstream.ok) {
    const status = upstream.status === 429 ? 429 : 502;
    const message =
      upstream.status === 429
        ? 'Gemini API rate limit reached. Please try again in a moment.'
        : rawResult?.error?.message || 'Gemini API returned an error.';
    return NextResponse.json({ detail: message }, { status });
  }

  const text = rawResult?.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? '')
    .join('')
    .trim();

  if (!text) {
    return NextResponse.json({ detail: 'LLM returned an empty response.' }, { status: 502 });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return NextResponse.json(
      { detail: 'LLM output was not valid JSON and was rejected before injection.' },
      { status: 502 },
    );
  }

  try {
    if (payload.mode === 'poll-synthesiser') {
      const validated = validatePollPayload(parsed);
      const injectedMarkdown = formatPollBlock(validated);
      return NextResponse.json({
        mode: payload.mode,
        summary: validated.summary,
        injectedMarkdown,
        result: validated,
      });
    }

    const validated = validateAuditPayload(parsed);
    const injectedMarkdown = formatAuditCallouts(validated);
    return NextResponse.json({
      mode: payload.mode,
      summary:
        validated.findings.length === 0
          ? `Audit passed: ${validated.summary}`
          : `Audit injected ${validated.findings.length} finding${validated.findings.length === 1 ? '' : 's'}.`,
      injectedMarkdown,
      result: validated,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      {
        detail:
          err instanceof Error
            ? `Structured output validation failed: ${err.message}`
            : 'Structured output validation failed.',
      },
      { status: 502 },
    );
  }
}
