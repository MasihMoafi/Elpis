import collections
import json
import os
import pathlib
import re

root = pathlib.Path(os.environ['ELPIS_SPEED_EVIDENCE'])
label = os.environ['ELPIS_SPEED_LABEL']
print(label, 'large', os.environ['ELPIS_SPEED_LARGE'])


def read(path):
    return json.loads(path.read_bytes())


def hot(profile, origin, start, end):
    frames = {node['id']: node['callFrame'] for node in profile['nodes']}
    counts = collections.Counter()
    at = profile['startTime'] - origin
    for sample, delta in zip(profile['samples'], profile['timeDeltas']):
        at += delta
        if start * 1000 <= at <= end * 1000:
            f = frames[sample]
            name = re.sub(r'[^a-zA-Z0-9_$. ()]', '', f['functionName'])[:48]
            chunk = re.search(r'/([a-zA-Z0-9._-]+\.js)(?:\?|$)', f['url'])
            loc = chunk[1] if chunk else 'runtime'
            counts[f"{name}@{loc}:{f['lineNumber']+1}:{f['columnNumber']+1}"] += 1
    print('sample counts', counts.most_common(8))


report = root / 'files.json'
if report.exists():
    data = read(report)
    events = read(root / 'files.trace')['traceEvents']
    cpu = root / 'files.trace.cpu'
    profile = read(cpu) if cpu.exists() else None
    for item in data['samples'] + data['interactions']:
        print('file', item['name'], round(item.get('paintMs', item.get('elapsedMs')), 1), item['longestTaskMs'])
        for task in item.get('tasks', []):
            start = task['start']
            end = start + task['duration']
            hot(profile['profile'], profile['origin'], start, end)
            near = [e for e in events if e.get('ph') == 'X' and e.get('dur', 0) > 1000
                    and start - 1 <= (e['ts'] - profile['origin']) / 1000 <= end]
            print('overlapping events in microseconds', [(e['name'], e['dur']) for e in sorted(near, key=lambda e: -e['dur'])[:10]])
    if not profile:
        print('control longest events', [(e['name'], e['dur']) for e in sorted(
            (e for e in events if e.get('ph') == 'X' and e.get('dur', 0) >= 40000),
            key=lambda e: -e['dur'])[:8]])

chat = root / f'{label}.json'
if chat.exists():
    data = read(chat)
    for phase in ('typing', 'streaming'):
        sample = data.get(phase)
        if not sample:
            continue
        print(phase, len(sample['samples']), 'p95', round(sample['p95'], 1), 'max', round(sample['max'], 1),
              'over170', sum(ms > 170 for ms in sample['samples']), 'worst', sample.get('evidence', {}).get('worst'))
        for t in sample['timings']:
            if t['secondFrameMs'] - t['key']['createdMs'] > 170:
                for path in root.glob(f'{label}-{phase}*.cpuprofile'):
                    hot(read(path), data['navigationStartUs'], t['key']['createdMs'], t['secondFrameMs'])
