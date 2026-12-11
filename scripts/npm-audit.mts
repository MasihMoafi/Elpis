#!/usr/bin/env node
// Audits every committed npm production dependency closure used by shipped or published Elpis code.
// scripts/npm-audit-accepted.json is not a package-wide mute: it names individual advisories and the evidence for accepting each one.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type AuditVia = string | {
  name?: string;
  title?: string;
  severity?: string;
  range?: string;
  url?: string;
};
type AuditReport = {
  vulnerabilities?: Record<string, { via?: AuditVia[] }>;
};
type AcceptedProject = Record<string, { reason: string; advisories: string[] }>;
type AcceptedConfig = Record<string, AcceptedProject>;
export type AuditAdvisory = {
  name: string;
  id: string;
  title: string;
  severity: string;
  range: string;
  dependents: string[];
};

const projects = ['apps/elpis-desktop', 'tools/elpis-claude', 'website'] as const;
const script = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(script), '..');

function advisoryId(url: string | undefined): string {
  if (!url) return 'unidentified-advisory';
  const match = url.match(/GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}/i);
  return match ? `GHSA-${match[0].slice(5).toLowerCase()}` : url;
}

export function collectAdvisories(report: AuditReport): AuditAdvisory[] {
  const advisories = new Map<string, AuditAdvisory & { dependentSet: Set<string> }>();
  for (const [dependent, vulnerability] of Object.entries(report.vulnerabilities ?? {})) {
    for (const via of vulnerability.via ?? []) {
      if (typeof via === 'string') continue;
      const name = via.name ?? 'unknown-package';
      const id = advisoryId(via.url);
      const key = `${name}\0${id}`;
      const existing = advisories.get(key) ?? {
        name,
        id,
        title: via.title ?? 'untitled advisory',
        severity: via.severity ?? 'unknown',
        range: via.range ?? 'unknown range',
        dependents: [],
        dependentSet: new Set<string>(),
      };
      existing.dependentSet.add(dependent);
      advisories.set(key, existing);
    }
  }
  return [...advisories.values()]
    .map(entry => {
      const { dependentSet, ...advisory } = entry;
      return { ...advisory, dependents: [...dependentSet].sort() };
    })
    .sort((left, right) => `${left.name}${left.id}`.localeCompare(`${right.name}${right.id}`));
}

export function unacceptedAdvisories(report: AuditReport, accepted: AcceptedProject | undefined): AuditAdvisory[] {
  return collectAdvisories(report).filter(advisory => {
    const entry = accepted?.[advisory.name];
    return !entry?.advisories.includes(advisory.id);
  });
}

export function staleAcceptedAdvisories(report: AuditReport, accepted: AcceptedProject | undefined): { name: string; id: string }[] {
  const present = new Set(collectAdvisories(report).map(advisory => `${advisory.name}\0${advisory.id}`));
  return Object.entries(accepted ?? {}).flatMap(([name, entry]) =>
    entry.advisories
      .filter(id => !present.has(`${name}\0${id}`))
      .map(id => ({ name, id })),
  );
}

function auditProject(project: string): AuditReport {
  const cwd = path.join(root, project);
  for (const file of ['package.json', 'package-lock.json']) {
    if (!existsSync(path.join(cwd, file))) throw Error(`${project} is missing ${file}`);
  }
  const result = spawnSync('npm', ['audit', '--omit=dev', '--json'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) {
    throw Error(`npm audit failed for ${project} with exit ${result.status}\n${result.stderr}\n${result.stdout.slice(0, 1000)}`);
  }
  try {
    const report = JSON.parse(result.stdout) as AuditReport & { auditReportVersion?: unknown };
    if (typeof report.auditReportVersion !== 'number' || typeof report.vulnerabilities !== 'object' || report.vulnerabilities === null) {
      throw Error('missing audit report fields');
    }
    return report;
  } catch {
    throw Error(`npm audit did not return a complete report for ${project}\n${result.stderr}\n${result.stdout.slice(0, 1000)}`);
  }
}

function main(): void {
  const configPath = path.join(root, 'scripts/npm-audit-accepted.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as AcceptedConfig;
  const failures: string[] = [];
  let acceptedCount = 0;
  for (const project of projects) {
    const report = auditProject(project);
    const accepted = config[project];
    const advisories = collectAdvisories(report);
    acceptedCount += advisories.filter(advisory => accepted?.[advisory.name]?.advisories.includes(advisory.id)).length;
    for (const advisory of unacceptedAdvisories(report, accepted)) {
      failures.push([
        `${project}: ${advisory.name} ${advisory.id} (${advisory.severity}, ${advisory.range})`,
        `  ${advisory.title}`,
        `  affects npm package${advisory.dependents.length === 1 ? '' : 's'}: ${advisory.dependents.join(', ')}`,
        '  fix the dependency or add this exact advisory to scripts/npm-audit-accepted.json with evidence',
      ].join('\n'));
    }
    for (const advisory of staleAcceptedAdvisories(report, accepted)) {
      failures.push(`${project}: ${advisory.name} ${advisory.id} is no longer reported; remove its stale acceptance from scripts/npm-audit-accepted.json`);
    }
  }
  if (failures.length) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
    return;
  }
  console.log(`npm production audit passed for ${projects.length} packages (${acceptedCount} reviewed advisories accepted).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) main();
