/**
 * The closure check's one GitHub issue, over the REST API with the workflow's
 * own token (`issues: write` and nothing else). Runs on Node's type stripping.
 */

import { ISSUE_TITLE, planIssue, readMarker, type ExistingIssue, type Report } from './closure-report.ts';

export interface GitHub {
  fetch: typeof fetch;
  token: string;
  /** `owner/name`. */
  repo: string;
}

/** Who the workflow's token writes as: an issue by anyone else is never taken for this check's. */
const BOT = 'github-actions[bot]';

async function call(github: GitHub, method: string, route: string, body?: unknown): Promise<unknown> {
  const res = await github.fetch(`https://api.github.com/repos/${github.repo}${route}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${github.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status} to ${method} ${route.replace(/\?.*/, '')}`);
  return res.json();
}

/** The check's issue, open or closed: the newest one the workflow wrote that carries its marker. */
export async function findIssue(github: GitHub): Promise<ExistingIssue | null> {
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({ creator: BOT, state: 'all', per_page: '100', page: String(page) });
    const issues = (await call(github, 'GET', `/issues?${query}`)) as {
      number: number;
      state: string;
      body: string | null;
      user: { login: string } | null;
      pull_request?: unknown;
    }[];
    const ours = issues.find(i => !i.pull_request && i.user?.login === BOT && readMarker(i.body ?? '') !== null);
    if (ours) return { number: ours.number, open: ours.state === 'open', body: ours.body ?? '' };
    if (issues.length < 100) return null;
  }
}

/** Bring the issue in line with a report; says what it did. */
export async function publish(report: Report, github: GitHub, runUrl: string): Promise<string> {
  const done: string[] = [];
  let existing = await findIssue(github);
  let plan = planIssue(existing, report, runUrl);
  if (plan.action === 'create') {
    const { body } = plan;
    const made = (await call(github, 'POST', '/issues', { title: ISSUE_TITLE, body })) as { number: number };
    done.push(`Created #${made.number}.`);
    // What its body had no room for goes into comments.
    existing = { number: made.number, open: true, body };
    plan = planIssue(existing, report, runUrl);
  }
  if (plan.action === 'update') {
    // The comments first: if the edit then fails, the next run says them again rather than never.
    for (const body of plan.comments) await call(github, 'POST', `/issues/${plan.number}/comments`, { body });
    const state = plan.reopen ? { state: 'open' } : {};
    await call(github, 'PATCH', `/issues/${plan.number}`, { body: plan.body, ...state });
    const count = plan.comments.length;
    done.push(
      `Updated #${plan.number}${plan.reopen ? ' and reopened it' : ''}${count > 0 ? `, with ${count} comment(s)` : ''}.`
    );
  } else if (plan.action === 'none' && done.length === 0) {
    done.push(`No issue change: ${plan.why}.`);
  }
  return done.join(' ');
}
