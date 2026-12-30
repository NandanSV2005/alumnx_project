import { normalizeForMatch } from './gemini.js';
import { KNOWLEDGE_BASE, KNOWLEDGE_CHUNKS } from './knowledge.js';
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
  courseName: string | null;
  coveredSkills: string[];
  details: string;
  page: number | null;
  suggestedSkills: string[];
  suggestedProjects: string[];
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

const ACCELERATOR_CHUNK_IDS = new Set([
  'programs-fees-and-schedule',
  'curriculum-weeks-1-to-3',
  'curriculum-weeks-4-to-6',
  'accelerator-outcomes-and-plans',
]);

const MENTORSHIP_CHUNK_IDS = new Set(['personalised-ai-mentorship']);

const NORMALIZED_ACCELERATOR_CURRICULUM = normalizeForMatch(
  KNOWLEDGE_CHUNKS.filter((c) => ACCELERATOR_CHUNK_IDS.has(c.id))
    .map((c) => c.content)
    .join('\n')
);

const NORMALIZED_MENTORSHIP_CURRICULUM = normalizeForMatch(
  KNOWLEDGE_CHUNKS.filter((c) => MENTORSHIP_CHUNK_IDS.has(c.id))
    .map((c) => c.content)
    .join('\n')
);

function containsWholeTerm(haystack: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i').test(haystack);
}

function findCoveredMissingSkills(
  missingSkills: string[],
  curriculumText: string
): string[] {
  const covered: string[] = [];
  const seen = new Set<string>();

  for (const skill of missingSkills) {
    const norm = normalizeForMatch(skill);
    if (!norm || seen.has(norm)) continue;
    const terms = getSkillSearchTerms(skill);
    if (terms.some((t) => t.length >= 2 && containsWholeTerm(curriculumText, t))) {
      seen.add(norm);
      covered.push(skill);
    }
  }

  return covered;
}

function buildSelfStudyProjects(skills: string[]): string[] {
  if (skills.length === 0) {
    return [
      'Build and deploy a focused portfolio project solving a real workflow problem with a clear README and evaluation.',
    ];
  }
  const primary = skills.slice(0, 2).join(' and ');
  const projects = [
    `Build and deploy a small end-to-end project focused on ${primary}, with a clean README explaining design trade-offs.`,
  ];
  if (skills.length >= 2) {
    projects.push(
      `Create a focused evaluation or automation mini-app using ${skills[1]} (plus ${skills[2] ?? skills[0]}) and publish a live demo link.`
    );
  }
  return projects;
}

export function buildUpskillingRecommendation(
  profile: ResumeProfile,
  bestScore: number,
  missingSkills: string[] = []
): UpskillingRecommendation | null {
  if (bestScore >= 50) return null;

  const uniqueMissing: string[] = [];
  const seenMissing = new Set<string>();
  for (const skill of missingSkills) {
    const trimmed = skill.trim();
    const norm = normalizeForMatch(trimmed);
    if (trimmed && !seenMissing.has(norm)) {
      seenMissing.add(norm);
      uniqueMissing.push(trimmed);
    }
  }

  const topMissing = uniqueMissing.slice(0, 4);
  const normalizedKb = normalizeForMatch(KNOWLEDGE_BASE);
  const years = profile.experience.years;
  const isFresher = years < 1 || profile.experience.level === 'fresher';
  const isAcceleratorRange = !isFresher && years >= 1 && years <= 8;
  const isSenior = !isFresher && (years > 8 || profile.experience.level === 'senior');

  // 1. AI FDE Accelerator: ONLY for 1 to 8 years of experience AND only if its KB curriculum covers >= 1 missing skill
  if (isAcceleratorRange && normalizedKb.includes(normalizeForMatch('AI FDE Accelerator'))) {
    const covered = findCoveredMissingSkills(uniqueMissing, NORMALIZED_ACCELERATOR_CURRICULUM);
    if (covered.length > 0) {
      return {
        reason: `Your best job match score is ${bestScore}% (below 50%). The AI FDE Accelerator curriculum covers ${covered.join(', ')}.`,
        courseName: 'AI FDE Accelerator',
        coveredSkills: covered,
        details: `Live 6-week hands-on program for engineers with 1 to 8 years of experience covering ${covered.join(', ')} (₹20,060 incl. GST Standard / ₹25,000 incl. GST with Placement Support).`,
        page: 5,
        suggestedSkills: topMissing,
        suggestedProjects: [],
      };
    }
  }

  // 2. Personalised AI Mentorship: ONLY for senior professionals AND only if its KB curriculum covers >= 1 missing skill
  if (isSenior && normalizedKb.includes(normalizeForMatch('Personalised AI Mentorship'))) {
    const covered = findCoveredMissingSkills(uniqueMissing, NORMALIZED_MENTORSHIP_CURRICULUM);
    if (covered.length > 0) {
      return {
        reason: `Your best job match score is ${bestScore}% (below 50%). Personalised AI Mentorship covers ${covered.join(', ')}.`,
        courseName: 'Personalised AI Mentorship',
        coveredSkills: covered,
        details: `One-on-one AI guidance for senior professionals covering ${covered.join(', ')} (₹1,25,000, limited to 5 leaders per cohort, 6 months priority support).`,
        page: 7,
        suggestedSkills: topMissing,
        suggestedProjects: [],
      };
    }
  }

  // 3. Otherwise (including freshers, or when no Alumnx program covers the missing skills):
  //    suggest missing skills and 1-2 small projects, with NO Alumnx course (never suggest FDE Talent Hunt as a course).
  const suggestedProjects = buildSelfStudyProjects(topMissing);
  const skillsLabel =
    topMissing.length > 0 ? topMissing.join(', ') : 'the key role requirements';

  return {
    reason: `Your best job match score is ${bestScore}% (below 50%). Focus on building practical proof in ${skillsLabel}.`,
    courseName: null,
    coveredSkills: [],
    details: `Practice ${skillsLabel} through 1–2 small deployed projects you can show and explain.`,
    page: null,
    suggestedSkills: topMissing,
    suggestedProjects,
  };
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
  const aggregatedMissingSkills = recommendations.flatMap((j) => j.missingSkills);
  const upskilling = buildUpskillingRecommendation(
    profile,
    bestScore,
    aggregatedMissingSkills
  );

  return { recommendations, upskilling };
}
