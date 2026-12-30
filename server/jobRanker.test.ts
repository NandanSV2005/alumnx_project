import assert from 'node:assert/strict';
import { buildUpskillingRecommendation } from './jobRanker.js';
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

// 2a. 3 years experience with missing skill covered by AI FDE Accelerator curriculum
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
  assert.ok(
    !rec.coveredSkills.includes('Rust'),
    'Should not claim uncovered skill Rust is in the curriculum'
  );
  assert.ok(
    rec.reason.includes('LangGraph') && rec.reason.includes('MCP'),
    'Reason must explicitly name covered skills'
  );
}

// 2b. 3 years experience when NO missing skill is covered by AI FDE Accelerator curriculum
{
  const rec = buildUpskillingRecommendation(
    makeProfile('early', 3),
    20,
    ['Rust', 'eBPF', 'Verilog']
  );
  assert.ok(rec);
  assert.equal(
    rec.courseName,
    null,
    'Must not suggest AI FDE Accelerator when curriculum does not cover any missing skill'
  );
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
  assert.ok(rec.reason.includes('AI implementation roadmap'));
}

// 3b. 10 years experience (senior) with technical missing skills NOT in Personalised AI Mentorship KB text
{
  const rec = buildUpskillingRecommendation(
    makeProfile('senior', 10),
    25,
    ['LangGraph', 'MCP']
  );
  assert.ok(rec);
  assert.equal(
    rec.courseName,
    null,
    '10-year senior must not be suggested AI FDE Accelerator (1-8 yrs) or Personalised AI Mentorship when missing skills are not covered'
  );
  assert.ok(rec.suggestedSkills.includes('LangGraph'));
  assert.ok(rec.suggestedProjects.length >= 1 && rec.suggestedProjects.length <= 2);
}

// 4. Score >= 50: no upskilling needed
{
  const rec = buildUpskillingRecommendation(makeProfile('early', 3), 50, ['RAG']);
  assert.equal(rec, null);
}

console.log('UPSKILLING_TESTS_PASSED');
