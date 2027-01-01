import assert from 'node:assert/strict';
import {
  buildUpskillingRecommendation,
  getJobDedupeKey,
  getKeywordsForRole,
  matchesLocationFilter,
  matchesWorkModeFilter,
  rankJobsForResume,
  refineJobsByPreferences,
} from './jobRanker.js';
import { parseMcpJobsText, type ParsedJob } from './mcpJobs.js';
import type { ResumeProfile } from './resume.js';

function makeProfile(
  level: 'fresher' | 'early' | 'mid' | 'senior',
  years: number
): ResumeProfile {
  return {
    skills: [{ name: 'Python', proofLine: 'Skills: Python' }],
    experience: { level, years, roles: [] },
    projects: [],
  };
}

// 1. Fresher (0 years): NEVER suggest an Alumnx course (and never FDE Talent Hunt); suggest skills + 1-2 projects
{
  const rec = buildUpskillingRecommendation(
    makeProfile('fresher', 0),
    30,
    ['LangGraph', 'RAG', 'MCP']
  );
  assert.ok(rec, 'Fresher with score < 50 should get an upskilling suggestion');
  assert.equal(rec.courseName, null, 'Fresher must not be suggested an Alumnx course');
  assert.ok(
    !rec.reason.includes('FDE Talent Hunt') && !rec.details.includes('FDE Talent Hunt'),
    'Never suggest FDE Talent Hunt as a course'
  );
  assert.ok(rec.suggestedSkills.length > 0, 'Should suggest missing skills');
  assert.ok(
    rec.suggestedProjects.length >= 1 && rec.suggestedProjects.length <= 2,
    'Should suggest 1-2 small projects'
  );
}

// 2a. 3 years software experience with missing skill covered by AI FDE Accelerator curriculum
{
  const rec = buildUpskillingRecommendation(
    makeProfile('early', 3),
    35,
    ['LangGraph', 'MCP', 'Rust']
  );
  assert.ok(rec);
  assert.equal(rec.courseName, 'AI FDE Accelerator');
  assert.ok(
    rec.coveredSkills.includes('LangGraph') && rec.coveredSkills.includes('MCP'),
    'Should name covered missing skills'
  );
  assert.ok(!rec.coveredSkills.includes('Rust'));
  assert.ok(rec.reason.includes('LangGraph') && rec.reason.includes('MCP'));
}

// 2b. 3 years software experience when NO missing skill is covered by AI FDE Accelerator curriculum
{
  const rec = buildUpskillingRecommendation(
    makeProfile('early', 3),
    20,
    ['Rust', 'eBPF', 'Verilog']
  );
  assert.ok(rec);
  assert.equal(rec.courseName, null);
  assert.ok(rec.suggestedSkills.includes('Rust'));
  assert.ok(rec.suggestedProjects.length >= 1 && rec.suggestedProjects.length <= 2);
}

// 3a. 10 years experience (senior) with missing skill covered by Personalised AI Mentorship
{
  const rec = buildUpskillingRecommendation(
    makeProfile('senior', 10),
    25,
    ['AI implementation roadmap']
  );
  assert.ok(rec);
  assert.equal(rec.courseName, 'Personalised AI Mentorship');
  assert.ok(rec.coveredSkills.includes('AI implementation roadmap'));
}

// 3b. 10 years experience (senior) with technical missing skills NOT in Personalised AI Mentorship
{
  const rec = buildUpskillingRecommendation(
    makeProfile('senior', 10),
    25,
    ['LangGraph', 'MCP']
  );
  assert.ok(rec);
  assert.equal(rec.courseName, null);
  assert.ok(rec.suggestedProjects.length >= 1 && rec.suggestedProjects.length <= 2);
}

// 4. Chef (4 years, non-programming): hide 0-score jobs, NO AI FDE Accelerator, suggest beginner skills + 1-2 projects
{
  const chefResume = [
    'Ravi Sharma',
    'Experience:',
    'Sous Chef at Spice Garden Restaurant (2022 - 2026): Managed kitchen prep, menu planning, and food safety.',
    'Skills: French cuisine, Pastry baking, Inventory management, Food safety',
  ].join('\n');

  const chefProfile: ResumeProfile = {
    skills: [
      {
        name: 'French cuisine',
        proofLine: 'Skills: French cuisine, Pastry baking, Inventory management, Food safety',
      },
      {
        name: 'Food safety',
        proofLine: 'Skills: French cuisine, Pastry baking, Inventory management, Food safety',
      },
    ],
    experience: {
      level: 'mid',
      years: 4,
      roles: [
        {
          title: 'Sous Chef',
          company: 'Spice Garden Restaurant',
          duration: '2022 - 2026',
          proofLine:
            'Sous Chef at Spice Garden Restaurant (2022 - 2026): Managed kitchen prep, menu planning, and food safety.',
        },
      ],
    },
    projects: [],
  };

  const techJobs: ParsedJob[] = [
    {
      title: 'AI Automation Engineer',
      company: 'DataBeat',
      experienceText: '0-5 yrs',
      minYears: 0,
      maxYears: 5,
      location: 'Hyderabad',
      workMode: 'unknown',
      skills: ['Python', 'LangChain', 'RAG', 'MCP'],
      applyUrl: 'https://alumnx.com/jobs/1',
    },
    {
      title: 'Backend Engineer',
      company: 'CloudCo',
      experienceText: '2-5 yrs',
      minYears: 2,
      maxYears: 5,
      location: 'Bengaluru',
      workMode: 'unknown',
      skills: ['Node.js', 'TypeScript', 'PostgreSQL'],
      applyUrl: 'https://alumnx.com/jobs/2',
    },
  ];

  const { recommendations, upskilling } = rankJobsForResume(
    techJobs,
    chefProfile,
    chefResume,
    5
  );

  assert.equal(recommendations.length, 0, 'Jobs scoring 0 must be hidden');
  assert.ok(upskilling, 'Chef should receive upskilling guidance');
  assert.equal(
    upskilling.courseName,
    null,
    'Chef with 4 years non-software work must NOT be suggested AI FDE Accelerator'
  );
  assert.ok(upskilling.suggestedSkills.includes('Python'), 'Suggest beginner skills');
  assert.ok(
    upskilling.suggestedProjects.length >= 1 && upskilling.suggestedProjects.length <= 2,
    'Suggest 1-2 small beginner projects'
  );
}

// 5. Fresher developer (0 years):
//    - Hide 0-score jobs
//    - Prefer project/experience proof over skills-list proof
//    - Tie-breaker ranks job with more project/experience proof higher
//    - Hide "What to highlight" for jobs under 50
{
  const fresherResume = [
    'Ananya Rao',
    'Projects:',
    'Campus Q&A Bot: Built a chatbot using Python and React for college FAQs.',
    'Skills: Python, React, Docker, SQL',
  ].join('\n');

  const fresherProfile: ResumeProfile = {
    skills: [
      { name: 'Python', proofLine: 'Skills: Python, React, Docker, SQL' },
      { name: 'React', proofLine: 'Skills: Python, React, Docker, SQL' },
      { name: 'Docker', proofLine: 'Skills: Python, React, Docker, SQL' },
      { name: 'SQL', proofLine: 'Skills: Python, React, Docker, SQL' },
    ],
    experience: { level: 'fresher', years: 0, roles: [] },
    projects: [
      {
        name: 'Campus Q&A Bot',
        summary: 'Built a chatbot using Python and React for college FAQs.',
        skills: ['Python', 'React'],
        proofLine: 'Campus Q&A Bot: Built a chatbot using Python and React for college FAQs.',
      },
    ],
  };

  const jobs: ParsedJob[] = [
    // Job A: 50% match (Docker + SQL from skills list only -> 0 project proof)
    {
      title: 'DevOps Intern',
      company: 'InfraLabs',
      experienceText: 'Fresher',
      minYears: 0,
      maxYears: 1,
      location: 'Hyderabad',
      workMode: 'unknown',
      skills: ['Docker', 'SQL', 'Kubernetes', 'Terraform'],
      applyUrl: 'https://alumnx.com/jobs/a',
    },
    // Job B: 50% match (Python + React from project proof -> 2 project proofs) -> MUST rank above Job A!
    {
      title: 'Full Stack Intern',
      company: 'WebLabs',
      experienceText: 'Fresher',
      minYears: 0,
      maxYears: 1,
      location: 'Hyderabad',
      workMode: 'unknown',
      skills: ['Python', 'React', 'GraphQL', 'Redis'],
      applyUrl: 'https://alumnx.com/jobs/b',
    },
    // Job C: 25% match (< 50 -> highlights MUST be hidden)
    {
      title: 'Platform Intern',
      company: 'DataLabs',
      experienceText: 'Fresher',
      minYears: 0,
      maxYears: 1,
      location: 'Remote',
      workMode: 'remote',
      skills: ['Python', 'Go', 'Kafka', 'Spark'],
      applyUrl: 'https://alumnx.com/jobs/c',
    },
    // Job D: 0% match -> MUST be hidden
    {
      title: 'Embedded C Intern',
      company: 'ChipLabs',
      experienceText: 'Fresher',
      minYears: 0,
      maxYears: 1,
      location: 'Bengaluru',
      workMode: 'unknown',
      skills: ['Rust', 'Verilog', 'RTOS'],
      applyUrl: 'https://alumnx.com/jobs/d',
    },
  ];

  const { recommendations, upskilling } = rankJobsForResume(
    jobs,
    fresherProfile,
    fresherResume,
    5
  );

  assert.equal(recommendations.length, 3, '0-score job must be hidden');
  assert.equal(
    recommendations[0].title,
    'Full Stack Intern',
    'On tied 50% score, job with more project/experience proof must rank higher'
  );
  assert.equal(recommendations[1].title, 'DevOps Intern');

  // Proof for Python in Full Stack Intern must come from Projects, not the Skills list
  const pyProof = recommendations[0].matchedSkills.find((m) => m.skill === 'Python');
  assert.ok(pyProof);
  assert.equal(pyProof.source, 'project');
  assert.ok(pyProof.proofLine.includes('Campus Q&A Bot'));

  // Proof for Docker in DevOps Intern falls back to Skills list since no project line mentions Docker
  const dockerProof = recommendations[1].matchedSkills.find((m) => m.skill === 'Docker');
  assert.ok(dockerProof);
  assert.equal(dockerProof.source, 'skills');
  assert.ok(dockerProof.proofLine.startsWith('Skills:'));

  // Job >= 50 has highlights; Job < 50 has highlights hidden
  assert.ok(recommendations[0].highlights.length > 0);
  const lowJob = recommendations.find((r) => r.title === 'Platform Intern');
  assert.ok(lowJob);
  assert.equal(lowJob.score, 25);
  assert.equal(lowJob.highlights.length, 0, 'Highlights must be hidden for jobs under 50');

  // Best score is 50 -> no upskilling banner
  assert.equal(upskilling, null);
}

// 6. Multi-line Projects & Experience proof search:
//    Even when Gemini's project proofLine is only the title line, FastAPI, React, and TypeScript
//    in a project bullet line must be used as proof instead of the Skills list!
{
  const resume = [
    'Kiran Dev',
    'Experience',
    'Software Intern at BuildFast (2025)',
    '- Built REST endpoints with FastAPI and PostgreSQL for customer onboarding.',
    'Projects',
    'Alumnx Helper App',
    '- Developed an interactive chat UI using React and TypeScript with Tailwind CSS.',
    'Technical Skills',
    'Skills: FastAPI, React, TypeScript, Docker',
  ].join('\n');

  const profile: ResumeProfile = {
    skills: [
      { name: 'FastAPI', proofLine: 'Skills: FastAPI, React, TypeScript, Docker' },
      { name: 'React', proofLine: 'Skills: FastAPI, React, TypeScript, Docker' },
      { name: 'TypeScript', proofLine: 'Skills: FastAPI, React, TypeScript, Docker' },
      { name: 'Docker', proofLine: 'Skills: FastAPI, React, TypeScript, Docker' },
    ],
    experience: {
      level: 'fresher',
      years: 0,
      roles: [
        {
          title: 'Software Intern',
          company: 'BuildFast',
          duration: '2025',
          proofLine: 'Software Intern at BuildFast (2025)',
        },
      ],
    },
    projects: [
      {
        name: 'Alumnx Helper App',
        summary: 'Interactive chat UI',
        skills: ['React', 'TypeScript'],
        proofLine: 'Alumnx Helper App',
      },
    ],
  };

  const jobs: ParsedJob[] = [
    {
      title: 'Full Stack AI Developer',
      company: 'Alumnx Partner',
      experienceText: 'Fresher',
      minYears: 0,
      maxYears: 1,
      location: 'Hyderabad',
      workMode: 'unknown',
      skills: ['FastAPI', 'React', 'TypeScript', 'Docker'],
      applyUrl: 'https://alumnx.com/jobs/fs1',
    },
  ];

  const { recommendations } = rankJobsForResume(jobs, profile, resume, 5);
  assert.equal(recommendations.length, 1);
  const matches = recommendations[0].matchedSkills;

  const fastApi = matches.find((m) => m.skill === 'FastAPI');
  const react = matches.find((m) => m.skill === 'React');
  const ts = matches.find((m) => m.skill === 'TypeScript');
  const docker = matches.find((m) => m.skill === 'Docker');

  assert.ok(fastApi && fastApi.source === 'experience' && fastApi.proofLine.includes('REST endpoints'));
  assert.ok(react && react.source === 'project' && react.proofLine.includes('interactive chat UI'));
  assert.ok(ts && ts.source === 'project' && ts.proofLine.includes('interactive chat UI'));
  assert.ok(docker && docker.source === 'skills' && docker.proofLine.includes('Skills:'));
}

// 7. "Not what you're looking for?" job refinement tests:
//    - parse search_jobs_by_keyword Mode/Location/Experience without Skills
//    - strict location & workMode filters (unknown is NEVER a match)
//    - dedupe & exclude already-shown jobs
//    - score ONLY jobs that list skills; otherwise score === null ("Not scored")
//    - never return jobs that break chosen filters
{
  const kwText = [
    'Here are jobs matching "AI":',
    '',
    '1. **AI/ML Engineer (GenAI)**',
    '   Mode: hybrid | Location: Bengaluru, India | Experience: 1-3 yrs',
    '   Apply: https://alumnx.com/jobs/kw1',
    '',
    '2. **Senior AI Architect**',
    '   Mode: hybrid | Location: Bengaluru, India | Experience: 10+ yrs',
    '   Apply: https://alumnx.com/jobs/kw2',
    '',
    '3. **AI Engineer (Unknown Mode)**',
    '   Location: Bengaluru, India | Experience: 0-3 yrs',
    '   Apply: https://alumnx.com/jobs/kw3',
  ].join('\n');

  const parsedKw = parseMcpJobsText(kwText);
  assert.equal(parsedKw.length, 3);
  assert.equal(parsedKw[0].workMode, 'hybrid');
  assert.equal(parsedKw[2].workMode, 'unknown');

  // Unknown location or mode is NEVER a match
  assert.equal(matchesLocationFilter('', 'Bengaluru'), false);
  assert.equal(matchesLocationFilter('Not specified', 'Anywhere in India'), false);
  assert.equal(matchesLocationFilter('Remote', 'Outside India'), false);
  assert.equal(matchesLocationFilter('London, UK', 'Outside India'), true);
  assert.equal(matchesLocationFilter('Bengaluru, India', 'Outside India'), false);
  assert.equal(matchesWorkModeFilter('unknown', 'Hybrid'), false);
  assert.equal(matchesWorkModeFilter('unknown', 'Any'), true);

  const savedProfile = {
    skills: ['Python', 'LangChain'],
    experienceLevel: 'early' as const,
    experienceYears: 2,
    projects: [],
  };

  const extraJobs: ParsedJob[] = [
    // Duplicate of kw1 with skills added (should merge!)
    {
      title: 'AI/ML Engineer (GenAI)',
      company: 'GenLabs',
      experienceText: '1-3 yrs',
      minYears: 1,
      maxYears: 3,
      location: 'Bengaluru, India',
      workMode: 'hybrid',
      skills: ['Python', 'LangChain', 'Docker'],
      applyUrl: 'https://alumnx.com/jobs/kw1',
    },
    // Unscored job matching filters (no skills -> score === null)
    {
      title: 'Applied AI Developer',
      company: 'BetaAI',
      experienceText: '0-3 yrs',
      minYears: 0,
      maxYears: 3,
      location: 'Bengaluru, India',
      workMode: 'hybrid',
      skills: [],
      applyUrl: 'https://alumnx.com/jobs/kw4',
    },
    // Already shown job -> must be excluded
    {
      title: 'Already Shown AI Role',
      company: 'OldCo',
      experienceText: '0-3 yrs',
      minYears: 0,
      maxYears: 3,
      location: 'Bengaluru, India',
      workMode: 'hybrid',
      skills: ['Python'],
      applyUrl: 'https://alumnx.com/jobs/already-shown',
    },
  ];

  const alreadyShown = new Set([
    getJobDedupeKey({ title: 'Already Shown AI Role', applyUrl: 'https://alumnx.com/jobs/already-shown' }),
  ]);

  const refined = refineJobsByPreferences(
    [...parsedKw, ...extraJobs],
    savedProfile,
    { role: 'AI/ML', location: 'Bengaluru', workMode: 'Hybrid' },
    alreadyShown,
    5
  );

  // kw2 excluded (10+ yrs), kw3 excluded (unknown mode), already-shown excluded, kw1 deduped & merged
  assert.equal(refined.length, 2);
  assert.equal(refined[0].applyUrl, 'https://alumnx.com/jobs/kw1');
  assert.equal(refined[0].score, 67, 'Scored job with skills listed');
  assert.equal(refined[1].applyUrl, 'https://alumnx.com/jobs/kw4');
  assert.equal(refined[1].score, null, 'Unscored job without skills must have score === null');

  // Strict no-match check: Remote in Outside India -> 0 matches (never breaks filters)
  const noMatch = refineJobsByPreferences(
    [...parsedKw, ...extraJobs],
    savedProfile,
    { role: 'AI/ML', location: 'Outside India', workMode: 'Remote' },
    new Set(),
    5
  );
  assert.equal(noMatch.length, 0, 'Must return 0 when nothing matches chosen filters');

  // 8. New roles & locations + common city name aliases
  assert.deepEqual(getKeywordsForRole('Software / Backend'), ['Backend']);
  assert.deepEqual(getKeywordsForRole('Forward Deployed Engineer'), ['Forward Deployed', 'FDE']);
  assert.deepEqual(getKeywordsForRole('DevOps / Cloud'), ['DevOps', 'Cloud']);

  assert.equal(matchesLocationFilter('Bangalore, India', 'Bengaluru'), true);
  assert.equal(matchesLocationFilter('Bengaluru, Karnataka', 'Bengaluru'), true);
  assert.equal(matchesLocationFilter('New Delhi, India', 'Delhi NCR'), true);
  assert.equal(matchesLocationFilter('Gurugram, Haryana', 'Delhi NCR'), true);
  assert.equal(matchesLocationFilter('Gurgaon, India', 'Delhi NCR'), true);
  assert.equal(matchesLocationFilter('Noida, UP', 'Delhi NCR'), true);
  assert.equal(matchesLocationFilter('Mumbai, Maharashtra', 'Mumbai'), true);
  assert.equal(matchesLocationFilter('Bombay, India', 'Mumbai'), true);
  assert.equal(matchesLocationFilter('Pune, India', 'Pune'), true);
  assert.equal(matchesLocationFilter('Chennai, Tamil Nadu', 'Chennai'), true);
  assert.equal(matchesLocationFilter('Pune, India', 'Mumbai'), false);
  assert.equal(matchesLocationFilter('Hyderabad, India', 'Delhi NCR'), false);
  assert.equal(matchesLocationFilter('', 'Delhi NCR'), false);
}

console.log('ALL_JOB_RANKER_TESTS_PASSED');
