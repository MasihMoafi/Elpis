import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedDigest, checkPackage } from './verified-install.mts';

const digest='sha256:'+ 'a'.repeat(64), source='1'.repeat(40), tool='2'.repeat(40), engine='3'.repeat(64);
const run={status:'completed', conclusion:'success', event:'push',
  head_repository:{full_name:'MasihMoafi/Elpis'}, path:'.github/workflows/verified-desktop-install.yml', head_sha:tool};
const artifact={name:'launched-desktop-linux-x64',expired:false,digest};
const proof={source,engine,node:process.version};

test('accept the launched package with its selected engine',()=>{
  checkPackage(proof,source,engine,digest,approvedDigest(run,[artifact],tool));
});
test('refuse unverified builds, stale workflow versions and expired artifacts',()=>{
  assert.throws(()=>approvedDigest({...run,conclusion:'failure'},[artifact],tool));
  assert.throws(()=>approvedDigest(run,[artifact],source));
  assert.throws(()=>approvedDigest(run,[{...artifact,expired:true}],tool));
});
test('refuse a different package, checkout or engine even after a successful launch',()=>{
  assert.throws(()=>checkPackage(proof,source,engine,digest,'another digest'));
  assert.throws(()=>checkPackage(proof,tool,engine,digest,digest));
  assert.throws(()=>checkPackage(proof,source,'other engine',digest,digest));
});
