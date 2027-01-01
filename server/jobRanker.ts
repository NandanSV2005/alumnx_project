import { normalizeForMatch } from './gemini.js';
import { KNOWLEDGE_BASE, KNOWLEDGE_CHUNKS } from './knowledge.js';
import type { JobWorkMode, ParsedJob } from './mcpJobs.js';
import {
  findVerifiedLineForTerm,
  getResumeLines,
  lineExistsInResume,
  type ResumeProfile,
} from './resume.js';

export interface VerifiedSkillMatch {
  skill: string;
  proofLine: string;
  source?: 'project' | 'experience' | 'skills';
}

export interface RankedJobRecommendation {
  title: string;
  company: string;
  experienceText: string;
  location: string;
  workMode?: JobWorkMode;
  applyUrl: string | null;
  score: number | null;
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

const PROGRAMMING_SKILLS = new Set([
  'python', 'javascript', 'js', 'typescript', 'ts', 'java', 'c', 'c++', 'c#',
  'go', 'golang', 'rust', 'ruby', 'php', 'swift', 'kotlin', 'scala', 'r',
  'sql', 'mysql', 'postgresql', 'postgres', 'mongodb', 'redis',
  'react', 'reactjs', 'angular', 'vue', 'next.js', 'nextjs', 'svelte',
  'node.js', 'nodejs', 'express', 'fastapi', 'django', 'flask', 'spring',
  'html', 'css', 'tailwind', 'git', 'docker', 'kubernetes', 'k8s',
  'aws', 'gcp', 'azure', 'linux', 'bash', 'graphql', 'rest', 'api', 'apis',
  'pytorch', 'tensorflow', 'scikit-learn', 'pandas', 'numpy',
  'langchain', 'langgraph', 'rag', 'mcp', 'llm', 'llms', 'machine learning',
  'deep learning', 'computer vision', 'nlp', 'software engineering',
]);

const SOFTWARE_ROLE_REGEX =
  /\b(software|developer|engineer|programmer|coder|frontend|front-end|backend|back-end|full[\s-]?stack|devops|sre|data\s+scientist|ml|ai|sdet|qa\s+automation|web\s+dev|mobile\s+dev|app\s+dev|architect)\b/i;

const SKILLS_LIST_LINE_REGEX =
  /^\s*(technical\s+skills|core\s+skills|key\s+skills|skills|technologies|tech\s+stack|tools)\s*[:\-]/i;

const PROJECT_HEADING_REGEX =
  /^\s*(personal\s+projects|academic\s+projects|key\s+projects|selected\s+projects|notable\s+projects|projects)\s*[:\-]?\s*$/i;

const EXPERIENCE_HEADING_REGEX =
  /^\s*(work\s+experience|professional\s+experience|relevant\s+experience|employment\s+history|employment|internships?|experience)\s*[:\-]?\s*$/i;

const SKILLS_HEADING_REGEX =
  /^\s*(technical\s+skills|core\s+skills|key\s+skills|skills|technologies|tech\s+stack|tools)\s*[:\-]?\s*$/i;

const OTHER_HEADING_REGEX =
  /^\s*(education|certifications?|achievements?|awards?|publications?|summary|profile|objective|languages|interests|hobbies|references)\s*[:\-]?\s*$/i;

function partitionResumeLines(resumeLines: string[]): {
  projectSectionLines: string[];
  experienceSectionLines: string[];
  skillsSectionLines: string[];
  otherLines: string[];
} {
  const projectSectionLines: string[] = [];
  const experienceSectionLines: string[] = [];
  const skillsSectionLines: string[] = [];
  const otherLines: string[] = [];

  let currentSection: 'none' | 'projects' | 'experience' | 'skills' | 'other' = 'none';

  for (const line of resumeLines) {
    if (PROJECT_HEADING_REGEX.test(line)) {
      currentSection = 'projects';
      continue;
    }
    if (EXPERIENCE_HEADING_REGEX.test(line)) {
      currentSection = 'experience';
      continue;
    }
    if (SKILLS_HEADING_REGEX.test(line)) {
      currentSection = 'skills';
      continue;
    }
    if (OTHER_HEADING_REGEX.test(line)) {
      currentSection = 'other';
      continue;
    }

    if (SKILLS_LIST_LINE_REGEX.test(line)) {
      skillsSectionLines.push(line);
      continue;
    }

    if (currentSection === 'projects') {
      projectSectionLines.push(line);
    } else if (currentSection === 'experience') {
      experienceSectionLines.push(line);
    } else if (currentSection === 'skills') {
      skillsSectionLines.push(line);
    } else {
      otherLines.push(line);
    }
  }

  return {
    projectSectionLines,
    experienceSectionLines,
    skillsSectionLines,
    otherLines,
  };
}

export function hasProgrammingOrSoftwareBackground(profile: ResumeProfile): boolean {
  const hasCodingSkill = profile.skills.some((s) => {
    const terms = getSkillSearchTerms(s.name);
    return terms.some((t) => PROGRAMMING_SKILLS.has(t));
  });
  if (hasCodingSkill) return true;

  const hasSoftwareRole = profile.experience.roles.some((r) =>
    SOFTWARE_ROLE_REGEX.test(`${r.title} ${r.proofLine}`)
  );
  if (hasSoftwareRole) return true;

  return false;
}

function buildSelfStudyProjects(skills: string[], beginnerMode: boolean): string[] {
  if (beginnerMode) {
    const focus = skills.slice(0, 2).join(' and ');
    return [
      `Build a small starter script or web app using ${focus || 'Python and Git'} to automate a simple everyday task, and push it to GitHub with a clear README.`,
      `Create a tiny API-backed mini project (for example a simple tracker or Q&A tool) using ${skills[1] ?? 'Python'} and deploy it live.`,
    ];
  }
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
  const hasTechBackground = hasProgrammingOrSoftwareBackground(profile);
  const isFresher = years < 1 || profile.experience.level === 'fresher';
  const isAcceleratorEligible =
    !isFresher && years >= 1 && years <= 8 && hasTechBackground;
  const isSenior = !isFresher && (years > 8 || profile.experience.level === 'senior');

  // 1. AI FDE Accelerator: ONLY if programming skills or software work AND 1 to 8 years of that work
  //    AND its KB curriculum covers >= 1 missing skill
  if (
    isAcceleratorEligible &&
    normalizedKb.includes(normalizeForMatch('AI FDE Accelerator'))
  ) {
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

  // 3. Otherwise (including freshers, non-software backgrounds, or uncovered missing skills):
  //    suggest beginner/missing skills and 1-2 small projects, with NO Alumnx course.
  const beginnerMode = !hasTechBackground;
  const suggestedSkills = beginnerMode
    ? ['Python', 'Git', 'SQL', 'REST APIs']
    : topMissing.length > 0
      ? topMissing
      : ['Python', 'Git', 'APIs'];
  const suggestedProjects = buildSelfStudyProjects(suggestedSkills, beginnerMode);
  const skillsLabel = suggestedSkills.join(', ');

  return {
    reason: beginnerMode
      ? `Your best job match score is ${bestScore}% (below 50%). Start by building foundational programming skills (${skillsLabel}).`
      : `Your best job match score is ${bestScore}% (below 50%). Focus on building practical proof in ${skillsLabel}.`,
    courseName: null,
    coveredSkills: [],
    details: `Practice ${skillsLabel} through 1–2 small deployed projects you can show and explain.`,
    page: null,
    suggestedSkills,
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
  const {
    projectSectionLines,
    experienceSectionLines,
    skillsSectionLines,
    otherLines,
  } = partitionResumeLines(resumeLines);

  // Collect ALL project lines (every line in the Projects section + verified project proofLines)
  const dedupeLines = (lines: string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const l of lines) {
      const key = normalizeForMatch(l);
      if (key && !seen.has(key)) {
        seen.add(key);
        out.push(l);
      }
    }
    return out;
  };

  const projectProofLines = dedupeLines([
    ...projectSectionLines,
    ...profile.projects
      .map((p) => p.proofLine)
      .filter((line) => !SKILLS_LIST_LINE_REGEX.test(line) && lineExistsInResume(line, normalizedResume)),
  ]);

  const experienceProofLines = dedupeLines([
    ...experienceSectionLines,
    ...profile.experience.roles
      .map((r) => r.proofLine)
      .filter((line) => !SKILLS_LIST_LINE_REGEX.test(line) && lineExistsInResume(line, normalizedResume)),
  ]);

  const nonSkillsResumeLines = dedupeLines(
    otherLines.filter((line) => !SKILLS_LIST_LINE_REGEX.test(line))
  );

  // Map normalized extracted skill names -> verified proof lines
  const extractedSkillProofs = new Map<string, string>();
  for (const s of profile.skills) {
    if (lineExistsInResume(s.proofLine, normalizedResume)) {
      extractedSkillProofs.set(normalizeForMatch(s.name), s.proofLine);
    }
  }

  const findProofInLines = (
    searchTerms: string[],
    lines: string[]
  ): string | null => {
    for (const line of lines) {
      const normLine = normalizeForMatch(line);
      if (searchTerms.some((term) => term.length >= 2 && containsWholeTerm(normLine, term))) {
        return line.length > 180 ? `${line.slice(0, 177)}...` : line;
      }
    }
    return null;
  };

  const skillsOnlyFallbackLines = dedupeLines(skillsSectionLines);

  interface RankedCandidate {
    recommendation: RankedJobRecommendation;
    strongProofCount: number;
  }

  const ranked: RankedCandidate[] = [];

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
      let verifiedMatch: VerifiedSkillMatch | null = null;

      // 1. Prefer a verified line from Projects
      const projLine = findProofInLines(searchTerms, projectProofLines);
      if (projLine) {
        verifiedMatch = { skill: reqSkill, proofLine: projLine, source: 'project' };
      }

      // 2. Next prefer a verified line from Experience
      if (!verifiedMatch) {
        const expLine = findProofInLines(searchTerms, experienceProofLines);
        if (expLine) {
          verifiedMatch = { skill: reqSkill, proofLine: expLine, source: 'experience' };
        }
      }

      // 3. Check extracted skill proof if it is NOT a skills-list line
      if (!verifiedMatch) {
        for (const term of searchTerms) {
          const direct = extractedSkillProofs.get(term);
          if (
            direct &&
            !SKILLS_LIST_LINE_REGEX.test(direct) &&
            lineExistsInResume(direct, normalizedResume)
          ) {
            verifiedMatch = {
              skill: reqSkill,
              proofLine: direct,
              source:
                profile.experience.roles.length > 0 && profile.experience.years > 0
                  ? 'experience'
                  : 'project',
            };
            break;
          }
        }
      }

      // 4. Scan non-skills resume lines directly
      if (!verifiedMatch) {
        const nonSkillLine = findProofInLines(searchTerms, nonSkillsResumeLines);
        if (nonSkillLine && lineExistsInResume(nonSkillLine, normalizedResume)) {
          verifiedMatch = {
            skill: reqSkill,
            proofLine: nonSkillLine,
            source:
              profile.experience.roles.length > 0 && profile.experience.years > 0
                ? 'experience'
                : 'project',
          };
        }
      }

      // 5. Fallback to skills-list line ONLY if no project or experience line exists
      if (!verifiedMatch) {
        const skillsLine = findProofInLines(searchTerms, skillsOnlyFallbackLines);
        if (skillsLine && lineExistsInResume(skillsLine, normalizedResume)) {
          verifiedMatch = { skill: reqSkill, proofLine: skillsLine, source: 'skills' };
        }
      }

      if (!verifiedMatch) {
        for (const term of searchTerms) {
          const direct = extractedSkillProofs.get(term);
          if (direct && lineExistsInResume(direct, normalizedResume)) {
            verifiedMatch = { skill: reqSkill, proofLine: direct, source: 'skills' };
            break;
          }
        }
      }

      if (!verifiedMatch) {
        for (const term of searchTerms) {
          const foundLine = findVerifiedLineForTerm(term, resumeLines);
          if (foundLine && lineExistsInResume(foundLine, normalizedResume)) {
            verifiedMatch = { skill: reqSkill, proofLine: foundLine, source: 'skills' };
            break;
          }
        }
      }

      if (verifiedMatch) {
        matchedSkills.push(verifiedMatch);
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

    // Hide "What to highlight" for jobs under 50
    const { highlightType, highlights } =
      score >= 50
        ? buildHighlights(
            profile,
            matchedSkills.map((m) => m.skill)
          )
        : {
            highlightType:
              profile.experience.level !== 'fresher' && profile.experience.years > 0
                ? ('experience' as const)
                : ('projects' as const),
            highlights: [],
          };

    const strongProofCount = matchedSkills.filter(
      (m) => m.source === 'project' || m.source === 'experience'
    ).length;

    ranked.push({
      recommendation: {
        title: job.title,
        company: job.company,
        experienceText: job.experienceText || 'Not specified',
        location: job.location || 'Not specified',
        ...(job.workMode && job.workMode !== 'unknown' ? { workMode: job.workMode } : {}),
        applyUrl: job.applyUrl,
        score,
        experienceEligible,
        matchedSkills,
        missingSkills,
        highlightType,
        highlights,
      },
      strongProofCount,
    });
  }

  // Hide jobs scoring 0
  const nonZero = ranked.filter(
    (item) => item.recommendation.score !== null && item.recommendation.score > 0
  );
  const eligible = nonZero.filter((item) => item.recommendation.experienceEligible);
  const pool = eligible.length >= topK ? eligible : nonZero;

  // Sort: experience-eligible first -> highest score -> more project/experience proof -> more matched skills
  pool.sort((a, b) => {
    if (a.recommendation.experienceEligible !== b.recommendation.experienceEligible) {
      return a.recommendation.experienceEligible ? -1 : 1;
    }
    const scoreA = a.recommendation.score ?? -1;
    const scoreB = b.recommendation.score ?? -1;
    if (scoreB !== scoreA) {
      return scoreB - scoreA;
    }
    if (b.strongProofCount !== a.strongProofCount) {
      return b.strongProofCount - a.strongProofCount;
    }
    return b.recommendation.matchedSkills.length - a.recommendation.matchedSkills.length;
  });

  const recommendations = pool.slice(0, topK).map((item) => item.recommendation);
  const bestScore = recommendations.length > 0 ? (recommendations[0].score ?? 0) : 0;
  const aggregatedMissingSkills = (
    recommendations.length > 0
      ? recommendations
      : ranked.slice(0, topK).map((item) => item.recommendation)
  ).flatMap((j) => j.missingSkills);

  const upskilling = buildUpskillingRecommendation(
    profile,
    bestScore,
    aggregatedMissingSkills
  );

  return { recommendations, upskilling };
}

export type RoleChoice =
  | 'AI/ML'
  | 'Web development'
  | 'Data'
  | 'Software / Backend'
  | 'Forward Deployed Engineer'
  | 'DevOps / Cloud'
  | 'Other';
export type LocationChoice =
  | 'Bengaluru'
  | 'Hyderabad'
  | 'Pune'
  | 'Chennai'
  | 'Delhi NCR'
  | 'Mumbai'
  | 'Anywhere in India'
  | 'Outside India';
export type WorkModeChoice = 'Remote' | 'Hybrid' | 'Office' | 'Any';

export interface JobRefinePreferences {
  role: RoleChoice;
  customRole?: string;
  location: LocationChoice;
  workMode: WorkModeChoice;
}

export interface SavedResumeProfileSummary {
  skills: string[];
  experienceLevel: 'fresher' | 'early' | 'mid' | 'senior';
  experienceYears: number;
  projects: Array<{ name: string; summary: string; skills: string[] }>;
}

const INDIA_LOCATION_TERMS = [
  'india',
  'bengaluru',
  'bangalore',
  'hyderabad',
  'mumbai',
  'bombay',
  'navi mumbai',
  'thane',
  'pune',
  'chennai',
  'madras',
  'delhi',
  'new delhi',
  'ncr',
  'noida',
  'gurgaon',
  'gurugram',
  'faridabad',
  'ghaziabad',
  'kolkata',
  'ahmedabad',
  'jaipur',
  'kochi',
  'indore',
  'chandigarh',
  'telangana',
  'karnataka',
  'maharashtra',
  'tamil nadu',
  'gujarat',
  'kerala',
];

const UNKNOWN_LOCATION_VALUES = new Set([
  '',
  'not specified',
  'unknown',
  'n/a',
  'na',
  'tbd',
  'remote',
  'anywhere',
  'global',
]);

export function getJobDedupeKey(job: {
  applyUrl?: string | null;
  title: string;
  company?: string;
}): string {
  if (job.applyUrl) {
    return `url:${job.applyUrl.trim().toLowerCase().replace(/\/+$/, '')}`;
  }
  return `tc:${normalizeForMatch(job.title)}::${normalizeForMatch(job.company ?? '')}`;
}

export function getKeywordsForRole(
  role: RoleChoice,
  customRole?: string
): string[] {
  switch (role) {
    case 'AI/ML':
      return ['AI', 'Machine Learning'];
    case 'Web development':
      return ['React', 'Full Stack'];
    case 'Data':
      return ['Data'];
    case 'Software / Backend':
      return ['Backend'];
    case 'Forward Deployed Engineer':
      return ['Forward Deployed', 'FDE'];
    case 'DevOps / Cloud':
      return ['DevOps', 'Cloud'];
    case 'Other': {
      const cleaned = (customRole ?? '').trim();
      return cleaned ? [cleaned] : [];
    }
  }
}

export function matchesLocationFilter(
  jobLocation: string,
  choice: LocationChoice
): boolean {
  const norm = normalizeForMatch(jobLocation);
  // Unknown location is NEVER a match
  if (!norm || UNKNOWN_LOCATION_VALUES.has(norm)) {
    return false;
  }

  const isIndia = INDIA_LOCATION_TERMS.some((term) => containsWholeTerm(norm, term));

  switch (choice) {
    case 'Bengaluru':
      return containsWholeTerm(norm, 'bengaluru') || containsWholeTerm(norm, 'bangalore');
    case 'Hyderabad':
      return containsWholeTerm(norm, 'hyderabad');
    case 'Pune':
      return containsWholeTerm(norm, 'pune');
    case 'Chennai':
      return containsWholeTerm(norm, 'chennai') || containsWholeTerm(norm, 'madras');
    case 'Delhi NCR':
      return (
        containsWholeTerm(norm, 'delhi') ||
        containsWholeTerm(norm, 'new delhi') ||
        containsWholeTerm(norm, 'ncr') ||
        containsWholeTerm(norm, 'gurugram') ||
        containsWholeTerm(norm, 'gurgaon') ||
        containsWholeTerm(norm, 'noida') ||
        containsWholeTerm(norm, 'faridabad') ||
        containsWholeTerm(norm, 'ghaziabad')
      );
    case 'Mumbai':
      return (
        containsWholeTerm(norm, 'mumbai') ||
        containsWholeTerm(norm, 'bombay') ||
        containsWholeTerm(norm, 'navi mumbai') ||
        containsWholeTerm(norm, 'thane')
      );
    case 'Anywhere in India':
      return isIndia;
    case 'Outside India':
      return !isIndia;
  }
}

export function matchesWorkModeFilter(
  jobWorkMode: JobWorkMode | undefined,
  choice: WorkModeChoice
): boolean {
  if (choice === 'Any') return true;
  // Unknown work mode is NEVER a match when a specific mode is chosen
  if (!jobWorkMode || jobWorkMode === 'unknown') return false;
  if (choice === 'Remote') return jobWorkMode === 'remote';
  if (choice === 'Hybrid') return jobWorkMode === 'hybrid';
  if (choice === 'Office') return jobWorkMode === 'office';
  return false;
}

export function refineJobsByPreferences(
  rawJobs: ParsedJob[],
  savedProfile: SavedResumeProfileSummary,
  prefs: JobRefinePreferences,
  alreadyShownKeys: Set<string>,
  topK = 5
): RankedJobRecommendation[] {
  // 1. Merge & deduplicate jobs (preferring richer metadata when a job appears in both MCP searches)
  const mergedByKey = new Map<string, ParsedJob>();
  for (const job of rawJobs) {
    const key = getJobDedupeKey(job);
    const existing = mergedByKey.get(key);
    if (!existing) {
      mergedByKey.set(key, { ...job });
    } else {
      mergedByKey.set(key, {
        ...existing,
        company: existing.company || job.company,
        experienceText: existing.experienceText || job.experienceText,
        minYears: existing.minYears ?? job.minYears,
        maxYears: existing.maxYears ?? job.maxYears,
        location: existing.location || job.location,
        workMode: existing.workMode !== 'unknown' ? existing.workMode : job.workMode,
        skills: existing.skills.length >= job.skills.length ? existing.skills : job.skills,
        applyUrl: existing.applyUrl ?? job.applyUrl,
      });
    }
  }

  // Build normalized skill terms from the saved resume profile
  const savedSkillTerms = new Set<string>();
  const savedSkillLabelByTerm = new Map<string, string>();
  for (const skill of savedProfile.skills) {
    for (const term of getSkillSearchTerms(skill)) {
      savedSkillTerms.add(term);
      if (!savedSkillLabelByTerm.has(term)) {
        savedSkillLabelByTerm.set(term, skill);
      }
    }
  }

  const results: RankedJobRecommendation[] = [];

  for (const [key, job] of mergedByKey.entries()) {
    // 2. Skip jobs already shown in this chat
    if (alreadyShownKeys.has(key)) continue;

    // 3. Strict filters: experience, location, work mode (never break chosen filters; unknown is not a match)
    if (!isExperienceEligible(savedProfile.experienceYears, job.minYears, job.maxYears)) {
      continue;
    }
    if (!matchesLocationFilter(job.location, prefs.location)) {
      continue;
    }
    if (!matchesWorkModeFilter(job.workMode, prefs.workMode)) {
      continue;
    }

    // 4. Score ONLY jobs that list skills; otherwise score = null ("Not scored")
    let score: number | null = null;
    const matchedSkills: VerifiedSkillMatch[] = [];
    const missingSkills: string[] = [];

    if (job.skills.length > 0) {
      for (const reqSkill of job.skills) {
        const terms = getSkillSearchTerms(reqSkill);
        const matchedTerm = terms.find((t) => savedSkillTerms.has(t));
        if (matchedTerm) {
          matchedSkills.push({
            skill: reqSkill,
            proofLine: `Saved resume skill: ${savedSkillLabelByTerm.get(matchedTerm) ?? reqSkill}`,
            source: 'skills',
          });
        } else {
          missingSkills.push(reqSkill);
        }
      }
      score = Math.round((matchedSkills.length / job.skills.length) * 100);
    }

    const highlightType: 'experience' | 'projects' =
      savedProfile.experienceLevel !== 'fresher' && savedProfile.experienceYears > 0
        ? 'experience'
        : 'projects';

    const highlights =
      score !== null && score >= 50
        ? highlightType === 'projects' && savedProfile.projects.length > 0
          ? savedProfile.projects.slice(0, 2).map((p) =>
              p.summary ? `${p.name} — ${p.summary}` : p.name
            )
          : ['Highlight your relevant work experience and matching skills.']
        : [];

    results.push({
      title: job.title,
      company: job.company,
      experienceText: job.experienceText || 'Not specified',
      location: job.location,
      ...(job.workMode !== 'unknown' ? { workMode: job.workMode } : {}),
      applyUrl: job.applyUrl,
      score,
      experienceEligible: true,
      matchedSkills,
      missingSkills,
      highlightType,
      highlights,
    });
  }

  // Sort: scored jobs (highest score first), then unscored jobs
  results.sort((a, b) => {
    const aScored = a.score !== null;
    const bScored = b.score !== null;
    if (aScored !== bScored) return aScored ? -1 : 1;
    if (a.score !== null && b.score !== null && b.score !== a.score) {
      return b.score - a.score;
    }
    return b.matchedSkills.length - a.matchedSkills.length;
  });

  return results.slice(0, topK);
}
