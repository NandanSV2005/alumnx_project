import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ChatServiceError } from './gemini.js';

const ALLOWED_RESUME_TOOL = 'search_jobs_by_resume';
const ALLOWED_KEYWORD_TOOL = 'search_jobs_by_keyword';

// Hard allowlist: ONLY these two read-only search tools may ever be called (never post_job)
const ALLOWED_MCP_TOOLS = new Set<string>([
  ALLOWED_RESUME_TOOL,
  ALLOWED_KEYWORD_TOOL,
]);

export type JobWorkMode = 'remote' | 'hybrid' | 'office' | 'unknown';

export interface ParsedJob {
  title: string;
  company: string;
  experienceText: string;
  minYears: number | null;
  maxYears: number | null;
  location: string;
  workMode: JobWorkMode;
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

export function parseWorkMode(raw: string): JobWorkMode {
  const lower = raw.toLowerCase().trim();
  if (!lower) return 'unknown';
  if (/\b(remote|work\s+from\s+home|wfh)\b/.test(lower)) return 'remote';
  if (/\bhybrid\b/.test(lower)) return 'hybrid';
  if (/\b(office|on[\s-]?site|in[\s-]?office|wfo)\b/.test(lower)) return 'office';
  return 'unknown';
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
          const workMode = parseWorkMode(String(j.workMode ?? j.mode ?? ''));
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
            workMode,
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

  // Parse numbered plain-text / markdown blocks from search_jobs_by_resume or search_jobs_by_keyword:
  // 1. **Title** at Company  (or just: 1. **Title**)
  //    Mode: hybrid | Location: Bengaluru, India | Experience: 5+ yrs | Skills: ...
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
    let workMode: JobWorkMode = 'unknown';
    let skills: string[] = [];
    let applyUrl: string | null = null;

    for (const line of lines.slice(1)) {
      if (/^apply\s*:/i.test(line) || /https:\/\//i.test(line)) {
        const url = extractSafeHttpsUrl(line);
        if (url && !applyUrl) applyUrl = url;
      }

      const modeMatch = line.match(/(?:Work\s*)?Mode\s*:\s*([^|\n]+)/i);
      if (modeMatch && workMode === 'unknown') {
        workMode = parseWorkMode(modeMatch[1]);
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
        const rawSkills = skillsMatch[1].split(
          /\s*\|\s*(?:Apply|Location|Experience|Mode|Work\s*Mode)\s*:/i
        )[0];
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
      workMode,
      skills,
      applyUrl,
    });
  }

  return jobs;
}

interface CachedSchemas {
  urlKey: string;
  resumeTool: { resumeParam: string; topNParam: string | null } | null;
  keywordTool: { keywordParam: string; topNParam: string | null } | null;
}

let cachedSchemas: CachedSchemas | null = null;

async function discoverAllowedSchemas(
  client: Client,
  mcpUrlRaw: string
): Promise<CachedSchemas> {
  if (cachedSchemas && cachedSchemas.urlKey === mcpUrlRaw) {
    return cachedSchemas;
  }

  const toolsResult = await client.listTools();

  const extractProps = (toolName: string): Record<string, unknown> | null => {
    const tool = toolsResult.tools.find((t) => t.name === toolName);
    if (!tool) return null;
    if (
      tool.inputSchema &&
      typeof tool.inputSchema === 'object' &&
      'properties' in tool.inputSchema &&
      tool.inputSchema.properties &&
      typeof tool.inputSchema.properties === 'object'
    ) {
      return tool.inputSchema.properties as Record<string, unknown>;
    }
    return {};
  };

  const resumeProps = extractProps(ALLOWED_RESUME_TOOL);
  const keywordProps = extractProps(ALLOWED_KEYWORD_TOOL);

  cachedSchemas = {
    urlKey: mcpUrlRaw,
    resumeTool: resumeProps
      ? {
          resumeParam:
            'resumeText' in resumeProps
              ? 'resumeText'
              : 'resume' in resumeProps
                ? 'resume'
                : 'resumeText',
          topNParam:
            'topN' in resumeProps
              ? 'topN'
              : 'limit' in resumeProps
                ? 'limit'
                : null,
        }
      : null,
    keywordTool: keywordProps
      ? {
          keywordParam:
            'keyword' in keywordProps
              ? 'keyword'
              : 'query' in keywordProps
                ? 'query'
                : 'keyword',
          topNParam:
            'topN' in keywordProps
              ? 'topN'
              : 'limit' in keywordProps
                ? 'limit'
                : null,
        }
      : null,
  };

  return cachedSchemas;
}

async function callAllowedMcpTool(
  toolName: typeof ALLOWED_RESUME_TOOL | typeof ALLOWED_KEYWORD_TOOL,
  buildArgs: (schemas: CachedSchemas) => Record<string, unknown>
): Promise<ParsedJob[]> {
  if (!ALLOWED_MCP_TOOLS.has(toolName)) {
    throw new ChatServiceError(403, 'Requested MCP tool is not allowed.');
  }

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
    const schemas = await discoverAllowedSchemas(client, mcpUrlRaw);
    const args = buildArgs(schemas);

    const callResult = await client.callTool({
      name: toolName,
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
    console.log(`[MCP] ${toolName} response shape:`, {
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

export async function searchJobsViaMcp(
  scrubbedResumeText: string,
  topN = 15
): Promise<ParsedJob[]> {
  return callAllowedMcpTool(ALLOWED_RESUME_TOOL, (schemas) => {
    if (!schemas.resumeTool) {
      throw new ChatServiceError(
        502,
        'The job search service does not expose search_jobs_by_resume.'
      );
    }
    return {
      [schemas.resumeTool.resumeParam]: scrubbedResumeText.slice(0, 12_000),
      ...(schemas.resumeTool.topNParam ? { [schemas.resumeTool.topNParam]: topN } : {}),
    };
  });
}

export async function searchJobsByKeywordViaMcp(
  keyword: string,
  topN = 15
): Promise<ParsedJob[]> {
  const cleaned = keyword.trim();
  if (!cleaned) return [];
  return callAllowedMcpTool(ALLOWED_KEYWORD_TOOL, (schemas) => {
    if (!schemas.keywordTool) {
      throw new ChatServiceError(
        502,
        'The job search service does not expose search_jobs_by_keyword.'
      );
    }
    return {
      [schemas.keywordTool.keywordParam]: cleaned,
      ...(schemas.keywordTool.topNParam ? { [schemas.keywordTool.topNParam]: topN } : {}),
    };
  });
}
