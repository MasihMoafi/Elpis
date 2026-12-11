import test from 'node:test';
import assert from 'node:assert/strict';
import { collectAdvisories, staleAcceptedAdvisories, unacceptedAdvisories } from './npm-audit.mts';

const report = {
  vulnerabilities: {
    direct: {
      via: [
        {
          name: 'leaf',
          title: 'leaf vulnerability',
          severity: 'high',
          range: '<2.0.0',
          url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc',
        },
        'parent-chain-entry',
      ],
    },
    indirect: {
      via: [
        {
          name: 'leaf',
          title: 'leaf vulnerability',
          severity: 'high',
          range: '<2.0.0',
          url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc',
        },
      ],
    },
  },
};

test('npm audit triage deduplicates leaf advisories and keeps affected packages', () => {
  assert.deepEqual(collectAdvisories(report), [{
    name: 'leaf',
    id: 'GHSA-aaaa-bbbb-cccc',
    title: 'leaf vulnerability',
    severity: 'high',
    range: '<2.0.0',
    dependents: ['direct', 'indirect'],
  }]);
});

test('npm audit triage accepts only the exact reviewed advisory', () => {
  const accepted = {
    leaf: { reason: 'reviewed', advisories: ['GHSA-aaaa-bbbb-cccc'] },
  };
  assert.deepEqual(unacceptedAdvisories(report, accepted), []);
  const replacement = {
    vulnerabilities: {
      direct: {
        via: [{ ...report.vulnerabilities.direct.via[0], url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff' }],
      },
    },
  };
  assert.equal(unacceptedAdvisories(replacement, accepted).length, 1);
});

test('npm audit triage rejects stale acceptances so fixed advisories leave the list', () => {
  const accepted = {
    leaf: { reason: 'reviewed', advisories: ['GHSA-aaaa-bbbb-cccc', 'GHSA-dddd-eeee-ffff'] },
  };
  assert.deepEqual(staleAcceptedAdvisories(report, accepted), [{ name: 'leaf', id: 'GHSA-dddd-eeee-ffff' }]);
});
