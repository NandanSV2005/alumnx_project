import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ChatServiceError } from './gemini.js';

const ALLOWED_TOOL_NAME = 'search_jobs_by_resume';

export interface ParsedJob {
  title: string;
  company: string;
  experienceText: string;
  minYears: number | null;
  maxYears: number | null;
  location: string;
  skills: string[];
  applyUrl: string | null;
}

export function parseExperienceRange(
  expText: string
): { minYears: number | null; maxYears: number | null } {
  const lower = expText.toLowerCase().trim();
  if (!lower) return { minYears: null, maxYears: null };
  if (lower.includes('fresher') || lower.includes('intern') || lower.includes('entry')) {
    return { minYears: 0, maxYears: 1 };
  }

  const rangeMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:-|to|–|—)\s*(\d+(?:\.\d+)?)/);
  if (rangeMatch) {
    return {
      minYears: Number(rangeMatch[1]),
      maxYears: Number(rangeMatch[2]),
    };
  }

  const plusMatch = lower.match(/(\d+(?:\.\d+)?)\s*\+/);
  if (plusMatch) {
    return { minYears: Number(plusMatch[1]), maxYears: null };
  }

  const singleMatch = lower.match(/(\d+(?:\.\d+)?)/);
  if (singleMatch) {
    const val = Number(singleMatch[1]);
    return { minYears: val, maxYears: val + 2 };
  }

  return { minYears: null, maxYears: null };
}

function extractSafeHttpsUrl(raw: string): string | null {
  const match = raw.match(/https:\/\/[^\s)>\]"']+/i);
  if (!match) return null;
  try {
    const parsed = new URL(match[0]);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function parseMcpJobsText(text: string): ParsedJob[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  // Try JSON first in case the tool returns structured JSON
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { jobs?: unknown }).jobs)
          ? (parsed as { jobs: unknown[] }).jobs
          : null;

      if (arr) {
        const jobs: ParsedJob[] = [];
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue;
          const j = item as Record<string, unknown>;
          const title = String(j.title ?? j.jobTitle ?? '').trim();
          const company = String(j.company ?? j.companyName ?? '').trim();
          if (!title) continue;
          const experienceText = String(j.experience ?? j.experienceText ?? '').trim();
          const { minYears, maxYears } = parseExperienceRange(experienceText);
          const location = String(j.location ?? '').trim();
          const skills = Array.isArray(j.skills)
            ? j.skills.map((s) => String(s).trim()).filter(Boolean)
            : typeof j.skills === 'string'
              ? j.skills.split(',').map((s) => s.trim()).filter(Boolean)
              : [];
          const applyUrl = extractSafeHttpsUrl(String(j.applyUrl ?? j.applyLink ?? j.url ?? ''));
          jobs.push({
            title,
            company,
            experienceText,
            minYears,
            maxYears,
            location,
            skills,
            applyUrl,
          });
        }
        if (jobs.length > 0) return jobs;
      }
    } catch {
      // Fall through to plain-text parser
    }
  }

  // Parse numbered plain-text / markdown blocks:
  // 1. **Title** at Company
  //    Experience: ... | Location: ... | Skills: ...
  //    Apply: https://...
  const blocks = trimmed.split(/\n(?=\s*\d+\.\s+)/);
  const jobs: ParsedJob[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    const headerMatch = lines[0].match(/^\d+\.\s+(.+)$/);
    if (!headerMatch) continue;

    const headerRaw = headerMatch[1].replace(/\*\*/g, '').trim();
    let title = headerRaw;
    let company = '';

    const atIdx = headerRaw.lastIndexOf(' at ');
    if (atIdx > 0) {
      title = headerRaw.slice(0, atIdx).trim();
      company = headerRaw.slice(atIdx + 4).trim();
    }

    let experienceText = '';
    let location = '';
    let skills: string[] = [];
    let applyUrl: string | null = null;

    for (const line of lines.slice(1)) {
      if (/^apply\s*:/i.test(line) || /https:\/\//i.test(line)) {
        const url = extractSafeHttpsUrl(line);
        if (url && !applyUrl) applyUrl = url;
      }

      const expMatch = line.match(/Experience\s*:\s*([^|\n]+)/i);
      if (expMatch && !experienceText) {
        experienceText = expMatch[1].trim();
      }

      const locMatch = line.match(/Location\s*:\s*([^|\n]+)/i);
      if (locMatch && !location) {
        location = locMatch[1].trim();
      }

      const skillsMatch = line.match(/Skills\s*:\s*([^\n]+)/i);
      if (skillsMatch && skills.length === 0) {
        // Stop before another labeled field if pipe-delimited
        const rawSkills = skillsMatch[1].split(/\s*\|\s*(?:Apply|Location|Experience)\s*:/i)[0];
        skills = rawSkills
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }

    if (!title) continue;
    const { minYears, maxYears } = parseExperienceRange(experienceText);
    jobs.push({
      title,
      company,
      experienceText,
      minYears,
      maxYears,
      location,
      skills,
      applyUrl,
    });
  }

  return jobs;
}

interface CachedToolSchema {
  resumeParam: string;
  topNParam: string | null;
}

let cachedSchema: { urlKey: string; schema: CachedToolSchema } | null = null;

export async function searchJobsViaMcp(
  scrubbedResumeText: string,
  topN = 15
): Promise<ParsedJob[]> {
  const mcpUrlRaw = process.env.ALUMNX_MCP_URL?.trim();
  if (!mcpUrlRaw) {
    throw new ChatServiceError(
      500,
      'ALUMNX_MCP_URL is not configured on the server.'
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(mcpUrlRaw);
  } catch {
    throw new ChatServiceError(500, 'ALUMNX_MCP_URL is invalid.');
  }

  const client = new Client({
    name: 'alumnx-ai-labs-assistant',
    version: '0.1.0',
  });
  const transport = new StreamableHTTPClientTransport(parsedUrl);

  try {
    await client.connect(transport);

    // Call listTools first on cold start and cache the discovered schema for warm reuse
    let schema: CachedToolSchema;
    if (cachedSchema && cachedSchema.urlKey === mcpUrlRaw) {
      schema = cachedSchema.schema;
    } else {
      const toolsResult = await client.listTools();
      const targetTool = toolsResult.tools.find((t) => t.name === ALLOWED_TOOL_NAME);

      if (!targetTool) {
        throw new ChatServiceError(
          502,
          'The job search service does not expose search_jobs_by_resume.'
        );
      }

      const schemaProps =
        targetTool.inputSchema &&
        typeof targetTool.inputSchema === 'object' &&
        'properties' in targetTool.inputSchema &&
        targetTool.inputSchema.properties &&
        typeof targetTool.inputSchema.properties === 'object'
          ? (targetTool.inputSchema.properties as Record<string, unknown>)
          : {};

      schema = {
        resumeParam:
          'resumeText' in schemaProps
            ? 'resumeText'
            : 'resume' in schemaProps
              ? 'resume'
              : 'resumeText',
        topNParam:
          'topN' in schemaProps
            ? 'topN'
            : 'limit' in schemaProps
              ? 'limit'
              : null,
      };
      cachedSchema = { urlKey: mcpUrlRaw, schema };
    }

    const args: Record<string, unknown> = {
      [schema.resumeParam]: scrubbedResumeText.slice(0, 12_000),
      ...(schema.topNParam ? { [schema.topNParam]: topN } : {}),
    };

    // Hard allowlist: ONLY search_jobs_by_resume is ever invoked (never post_job)
    const callResult = await client.callTool({
      name: ALLOWED_TOOL_NAME,
      arguments: args,
    });

    const contentBlocks = Array.isArray(callResult.content) ? callResult.content : [];
    const textParts: string[] = [];
    for (const block of contentBlocks) {
      if (
        block &&
        typeof block === 'object' &&
        'type' in block &&
        block.type === 'text' &&
        'text' in block &&
        typeof block.text === 'string'
      ) {
        textParts.push(block.text);
      }
    }

    const combinedText = textParts.join('\n').trim();
    const parsedJobs = parseMcpJobsText(combinedText);

    // Log ONLY the response shape — never the resume text or MCP URL
    console.log('[MCP] search_jobs_by_resume response shape:', {
      resultKeys: Object.keys(callResult),
      contentBlockCount: contentBlocks.length,
      blockTypes: contentBlocks.map((b) =>
        b && typeof b === 'object' && 'type' in b ? String(b.type) : 'unknown'
      ),
      textLength: combinedText.length,
      parsedJobCount: parsedJobs.length,
    });

    return parsedJobs;
  } catch (err) {
    if (err instanceof ChatServiceError) throw err;
    throw new ChatServiceError(
      502,
      'Could not reach the Alumnx job search service (MCP). Please try again in a moment.'
    );
  } finally {
    await client.close().catch(() => {});
  }
}
