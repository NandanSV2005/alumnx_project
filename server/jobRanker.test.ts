import assert from 'node:assert/strict';
import {
  buildUpskillingRecommendation,
  rankJobsForResume,
} from './jobRanker.js';
import type { ParsedJob } from './mcpJobs.js';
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

console.log('ALL_JOB_RANKER_TESTS_PASSED');
