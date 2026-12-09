import { appendFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AuditError, checkAssets, localAssets, markdown, parseRules, releaseAssets } from './audit.mjs';

const env = process.env;
const input = key => (env[`INPUT_${key.toUpperCase()}`] ?? '').trim();

function annotate(level, message) {
  const safe = message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  console.log(`::${level}::${safe}`);
}

async function main() {
  const rules = parseRules(input('assets'));
  const mode = input('mode') || 'fail';
  if (!['fail', 'warn'].includes(mode)) throw new AuditError('mode must be fail or warn.');
  const directory = input('directory');
  const explicitTag = input('tag');
  if (directory && explicitTag) throw new AuditError('Provide directory or tag as the audit source.');
  const tag = explicitTag || (env.GITHUB_EVENT_NAME === 'release' ? env.GITHUB_REF_NAME : '');
  const repository = env.GITHUB_REPOSITORY;
  const assets = directory
    ? await localAssets(resolve(env.GITHUB_WORKSPACE || process.cwd(), directory), rules)
    : await releaseAssets({ repository, tag, token: input('github-token'), apiUrl: env.GITHUB_API_URL });
  const source = directory ? { type: 'directory' } : { type: 'release', repository, tag };
  const report = checkAssets(rules, assets, source);
  const folder = await mkdtemp(join(env.RUNNER_TEMP || tmpdir(), 'release-asset-check-'));
  const path = join(folder, 'release-assets.json');
  await writeFile(path, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, markdown(report));
  else console.log(markdown(report));
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, `status=${report.status}\nreport-path=${path}\n`);
  if (report.status === 'fail') {
    annotate(mode === 'fail' ? 'error' : 'warning', 'Release assets did not meet the required file rules.');
    if (mode === 'fail') process.exitCode = 1;
  }
}

main().catch(error => {
  annotate('error', error instanceof AuditError ? error.message : 'Could not complete the asset check. Verify runner permissions and GitHub API access.');
  process.exitCode = 1;
});
