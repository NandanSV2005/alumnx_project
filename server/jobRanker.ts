import { normalizeForMatch } from './gemini.js';
import { KNOWLEDGE_BASE } from './knowledge.js';
import type { ParsedJob } from './mcpJobs.js';
import {
  findVerifiedLineForTerm,
  getResumeLines,
  lineExistsInResume,
  type ResumeProfile,
} from './resume.js';

export interface VerifiedSkillMatch {
  skill: string;
  proofLine: string;
}

export interface RankedJobRecommendation {
  title: string;
  company: string;
  experienceText: string;
  location: string;
  applyUrl: string | null;
  score: number;
  experienceEligible: boolean;
  matchedSkills: VerifiedSkillMatch[];
  missingSkills: string[];
  highlightType: 'experience' | 'projects';
  highlights: string[];
}

export interface UpskillingRecommendation {
  reason: string;
  courseName: string;
  details: string;
  page: number;
}

const SKILL_ALIASES: Record<string, string[]> = {
  javascript: ['javascript', 'js', 'ecmascript'],
  typescript: ['typescript', 'ts'],
  python: ['python', 'py'],
  'node.js': ['node.js', 'nodejs', 'node'],
  'next.js': ['next.js', 'nextjs', 'next'],
  react: ['react', 'reactjs', 'react.js'],
  postgresql: ['postgresql', 'postgres', 'psql'],
  mongodb: ['mongodb', 'mongo'],
  'machine learning': ['machine learning', 'ml'],
  'generative ai': ['generative ai', 'genai', 'gen ai'],
  'large language models': ['large language models', 'llm', 'llms'],
  rag: ['rag', 'retrieval-augmented generation', 'retrieval augmented generation'],
  mcp: ['mcp', 'model context protocol'],
  sql: ['sql', 'mysql', 'postgresql', 'sqlite'],
  fastapi: ['fastapi', 'fast api'],
  langchain: ['langchain'],
  langgraph: ['langgraph'],
  docker: ['docker'],
  kubernetes: ['kubernetes', 'k8s'],
  aws: ['aws', 'amazon web services'],
  gcp: ['gcp', 'google cloud'],
};

function getSkillSearchTerms(skill: string): string[] {
  const norm = normalizeForMatch(skill);
  const terms = new Set<string>([norm]);
  for (const [canonical, aliases] of Object.entries(SKILL_ALIASES)) {
    if (canonical === norm || aliases.includes(norm)) {
      terms.add(canonical);
      for (const a of aliases) terms.add(a);
    }
  }
  return Array.from(terms);
}

function isExperienceEligible(
  candidateYears: number,
  jobMin: number | null,
  jobMax: number | null
): boolean {
  if (jobMin === null && jobMax === null) return true;
  // Allow 1 year flexibility below minYears (e.g. 0 yr fresher can apply to 0-1 or 1 yr entry)
  if (jobMin !== null && candidateYears + 1 < jobMin) return false;
  // Allow up to 2 years above maxYears
  if (jobMax !== null && candidateYears - 2 > jobMax) return false;
  return true;
}

function buildHighlights(
  profile: ResumeProfile,
  matchedSkillNames: string[]
): { highlightType: 'experience' | 'projects'; highlights: string[] } {
  const isWorker =
    profile.experience.level !== 'fresher' &&
    profile.experience.years > 0 &&
    profile.experience.roles.length > 0;

  if (isWorker) {
    const scoredRoles = profile.experience.roles.map((role) => {
      const text = normalizeForMatch(`${role.title} ${role.company} ${role.proofLine}`);
      const hits = matchedSkillNames.filter((s) => text.includes(normalizeForMatch(s))).length;
      return { role, hits };
    });
    scoredRoles.sort((a, b) => b.hits - a.hits);

    const highlights = scoredRoles.slice(0, 2).map(({ role }) => {
      const label = [role.title, role.company, role.duration].filter(Boolean).join(' · ');
      return label || role.proofLine;
    });

    return {
      highlightType: 'experience',
      highlights:
        highlights.length > 0
          ? highlights
          : ['Highlight your relevant work experience and production impact.'],
    };
  }

  const scoredProjects = profile.projects.map((proj) => {
    const text = normalizeForMatch(
      `${proj.name} ${proj.summary} ${proj.skills.join(' ')} ${proj.proofLine}`
    );
    const hits = matchedSkillNames.filter((s) => text.includes(normalizeForMatch(s))).length;
    return { proj, hits };
  });
  scoredProjects.sort((a, b) => b.hits - a.hits);

  const highlights = scoredProjects.slice(0, 2).map(({ proj }) =>
    proj.summary ? `${proj.name} — ${proj.summary}` : proj.name
  );

  return {
    highlightType: 'projects',
    highlights:
      highlights.length > 0
        ? highlights
        : ['Highlight your hands-on projects and deployed demos.'],
  };
}

export function buildUpskillingRecommendation(
  profile: ResumeProfile,
  bestScore: number
): UpskillingRecommendation | null {
  if (bestScore >= 50) return null;

  const normalizedKb = normalizeForMatch(KNOWLEDGE_BASE);

  // Pick a course explicitly listed in KNOWLEDGE_BASE based on candidate experience
  const candidates: Array<{ courseName: string; details: string; page: number }> =
    profile.experience.level === 'senior'
      ? [
          {
            courseName: 'Personalised AI Mentorship',
            details:
              'One-on-one AI guidance for senior professionals (₹1,25,000, limited to 5 leaders per cohort, 6 months priority support).',
            page: 7,
          },
          {
            courseName: 'AI FDE Accelerator',
            details:
              'Live 6-week hands-on program covering LLM APIs, agents, RAG, MCP, evaluation, security, and deployment (₹20,060 incl. GST Standard / ₹25,000 incl. GST with Placement Support).',
            page: 5,
          },
        ]
      : profile.experience.years >= 1
        ? [
            {
              courseName: 'AI FDE Accelerator',
              details:
                'Live 6-week hands-on program for engineers (1–8 years experience) covering LLM APIs, agents, RAG, MCP, evaluation, security, and deployment (₹20,060 incl. GST Standard / ₹25,000 incl. GST with Placement Support).',
              page: 5,
            },
          ]
        : [
            {
              courseName: 'FDE Talent Hunt',
              details:
                'Free, solo 1-week AI agent challenge to build a portfolio project and compete for a paid 2-month FDE internship or personal referral.',
              page: 16,
            },
            {
              courseName: 'AI FDE Accelerator',
              details:
                'Live 6-week hands-on program covering LLM APIs, agents, RAG, MCP, evaluation, security, and deployment.',
              page: 5,
            },
          ];

  for (const cand of candidates) {
    if (normalizedKb.includes(normalizeForMatch(cand.courseName))) {
      return {
        reason: `Your best job match score is ${bestScore}% (below 50%). Upskilling in the missing skills can significantly improve your match rate.`,
        courseName: cand.courseName,
        details: cand.details,
        page: cand.page,
      };
    }
  }

  return null;
}

export function rankJobsForResume(
  jobs: ParsedJob[],
  profile: ResumeProfile,
  scrubbedResumeText: string,
  topK = 5
): {
  recommendations: RankedJobRecommendation[];
  upskilling: UpskillingRecommendation | null;
} {
  const normalizedResume = normalizeForMatch(scrubbedResumeText);
  const resumeLines = getResumeLines(scrubbedResumeText);

  // Map normalized extracted skill names -> verified proof lines
  const extractedSkillProofs = new Map<string, string>();
  for (const s of profile.skills) {
    if (lineExistsInResume(s.proofLine, normalizedResume)) {
      extractedSkillProofs.set(normalizeForMatch(s.name), s.proofLine);
    }
  }

  const ranked: RankedJobRecommendation[] = [];

  for (const job of jobs) {
    const experienceEligible = isExperienceEligible(
      profile.experience.years,
      job.minYears,
      job.maxYears
    );

    const matchedSkills: VerifiedSkillMatch[] = [];
    const missingSkills: string[] = [];

    for (const reqSkill of job.skills) {
      const searchTerms = getSkillSearchTerms(reqSkill);
      let verifiedProof: string | null = null;

      // 1. Check extracted skills whose proofLine is verified in the resume
      for (const term of searchTerms) {
        const direct = extractedSkillProofs.get(term);
        if (direct && lineExistsInResume(direct, normalizedResume)) {
          verifiedProof = direct;
          break;
        }
      }

      // 2. Fallback: scan scrubbed resume lines directly for an exact match
      if (!verifiedProof) {
        for (const term of searchTerms) {
          const foundLine = findVerifiedLineForTerm(term, resumeLines);
          if (foundLine && lineExistsInResume(foundLine, normalizedResume)) {
            verifiedProof = foundLine;
            break;
          }
        }
      }

      if (verifiedProof) {
        matchedSkills.push({ skill: reqSkill, proofLine: verifiedProof });
      } else {
        missingSkills.push(reqSkill);
      }
    }

    let score =
      job.skills.length > 0
        ? Math.round((matchedSkills.length / job.skills.length) * 100)
        : 0;

    // Apply an experience penalty if outside the job's experience range
    if (!experienceEligible) {
      score = Math.max(0, Math.round(score * 0.6));
    }

    const { highlightType, highlights } = buildHighlights(
      profile,
      matchedSkills.map((m) => m.skill)
    );

    ranked.push({
      title: job.title,
      company: job.company,
      experienceText: job.experienceText || 'Not specified',
      location: job.location || 'Not specified',
      applyUrl: job.applyUrl,
      score,
      experienceEligible,
      matchedSkills,
      missingSkills,
      highlightType,
      highlights,
    });
  }

  // Prefer experience-eligible jobs first, then highest score, then most matched skills
  const eligible = ranked.filter((j) => j.experienceEligible);
  const pool = eligible.length >= topK ? eligible : ranked;

  pool.sort((a, b) => {
    if (a.experienceEligible !== b.experienceEligible) {
      return a.experienceEligible ? -1 : 1;
    }
    if (b.score !== a.score) return b.score - a.score;
    return b.matchedSkills.length - a.matchedSkills.length;
  });

  const recommendations = pool.slice(0, topK);
  const bestScore = recommendations.length > 0 ? recommendations[0].score : 0;
  const upskilling = buildUpskillingRecommendation(profile, bestScore);

  return { recommendations, upskilling };
}
