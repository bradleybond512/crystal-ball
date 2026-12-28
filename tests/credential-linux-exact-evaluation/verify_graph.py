#!/usr/bin/env python3
"""Exact locked credential subtree verification, no service access."""
import hashlib
import json
import re
import subprocess
import sys
import tomllib
from pathlib import Path

TARGET = 'x86_64-unknown-linux-gnu'
ROOT = Path(__file__).resolve().parent


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def run(manifest, *args):
    return subprocess.check_output(['cargo', *args, '--manifest-path', str(manifest)], text=True)


def tree(manifest, package, edge, fmt):
    raw = run(manifest, 'tree', '--locked', '--target', TARGET, '-p', package, '-e', edge, '--no-dedupe', '--prefix', 'depth', '--format', fmt)
    stack, labels, edges = [], set(), set()
    for line in raw.splitlines():
        match = re.fullmatch(r'(\d+)(.*)', line)
        if match is None:
            raise ValueError(f'unexpected tree line: {line}')
        depth, label = int(match[1]), match[2]
        stack = stack[:depth]
        if len(stack) != depth:
            raise ValueError('invalid tree depth')
        labels.add(label)
        if depth:
            edges.add((stack[-1], label))
        stack.append(label)
    return sorted(labels), sorted([list(edge) for edge in edges])


def graph(manifest, package):
    manifest = Path(manifest)
    labels, edges = tree(manifest, package, 'normal,build', '{p} [{f}]')
    feature_labels, feature_edges = tree(manifest, package, 'features', '{p}')
    selected = set()
    for label in labels:
        match = re.match(r'^(\S+) v([^ ]+) ', label)
        if not match:
            raise ValueError(f'unexpected package label: {label}')
        selected.add((match[1], match[2]))
    metadata = json.loads(run(manifest, 'metadata', '--locked', '--format-version=1', '--filter-platform', TARGET))
    nodes = {node['id']: node for node in metadata['resolve']['nodes']}
    locked = {(p['name'], p['version']): p for p in tomllib.loads((manifest.parent / 'Cargo.lock').read_text())['package']}
    records = []
    for p in metadata['packages']:
        identity = (p['name'], p['version'])
        if identity not in selected:
            continue
        entry = locked[identity]
        if p['source'] != entry.get('source') or not entry.get('checksum'):
            raise ValueError(f'non-registry or checksum missing: {identity}')
        dep_edges = []
        for d in nodes[p['id']]['deps']:
            other = next(item for item in metadata['packages'] if item['id'] == d['pkg'])
            if (other['name'], other['version']) in selected:
                for kind in d['dep_kinds']:
                    if kind['kind'] != 'dev':
                        dep_edges.append([d['name'], other['name'], other['version'], kind['kind'] or 'normal', kind['target'] or ''])
        records.append({'name': identity[0], 'version': identity[1], 'source': entry['source'], 'checksum': entry['checksum'], 'metadata_features': sorted(nodes[p['id']]['features']), 'selected_metadata_edges': sorted(dep_edges)})
    if len(records) != len(selected):
        raise ValueError('selected metadata package count mismatch')
    return {'packages': sorted(records, key=lambda x: (x['name'], x['version'])), 'active_units': labels, 'normal_build_edges': edges, 'feature_nodes': feature_labels, 'feature_edges': feature_edges}


def require(condition, label):
    if not condition:
        raise SystemExit(f'FAIL {label}')


def verify():
    expected = json.loads((ROOT / 'graph-proof.json').read_text())
    require(subprocess.check_output(['cargo', '-V'], text=True).startswith('cargo 1.93.1 '), 'Cargo version')
    require(subprocess.check_output(['rustc', '-V'], text=True).startswith('rustc 1.93.1 '), 'rustc version')
    require(expected['target'] == TARGET, 'target mismatch')
    for name, digest in expected['production_sources'].items():
        require(sha(ROOT / 'new/src' / name) == digest, f'production source hash {name}')
    provenance = json.loads((ROOT / 'registry-provenance.json').read_text())
    checked = {(r['name'], r['version'], r['checksum']) for r in provenance if r['checksum_matches_lock'] and r['age_ok'] and not r['yanked']}
    actual_lock_records = set()
    for client, package in [('old', 'keyring'), ('new', 'dbus-secret-service')]:
        spec = expected[client]
        require(sha(ROOT / client / 'Cargo.lock') == spec['fixture_lock_sha256'], f'{client} fixture lock hash')
        for p in tomllib.loads((ROOT / client / 'Cargo.lock').read_text())['package']:
            if p.get('source'):
                require(p['source'] == 'registry+https://github.com/rust-lang/crates.io-index', f'{client} registry source')
                actual_lock_records.add((p['name'], p['version'], p['checksum']))
        actual = graph(ROOT / client / 'Cargo.toml', package)
        require(actual == spec['graph'], f'{client} exact selected package/source/checksum/metadata feature/unit feature/build/feature-edge graph')
        print(f'PASS {client} exact graph: {len(actual["packages"])} packages, {len(actual["normal_build_edges"])} normal/build edges, {len(actual["feature_edges"])} feature edges')
    require(actual_lock_records == checked, 'full fixture lock registry provenance')
    print(f'PASS full registry provenance: {len(checked)} unique versions')
    print('PASS byte-identical production adapter and policy source hashes')


if __name__ == '__main__':
    if len(sys.argv) != 1:
        raise SystemExit('usage: verify_graph.py')
    verify()
